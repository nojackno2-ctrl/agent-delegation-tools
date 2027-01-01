import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { DIFFICULTIES, DIFFICULTY_MODELS, MODEL_RATES } from '../core/defaults.js';
import { clearExecutableCache } from '../core/executables.js';
import { AgentName, AgentQuotaReport } from '../core/types.js';
import { delegateTask, DelegateOptions } from '../services/dispatcher/delegate-service.js';
import { delegateParallel } from '../services/dispatcher/parallel-service.js';
import { recommendWorkerSlots } from '../services/quota/quota-service.js';
import { delegateTaskSchema, handleDelegateParallel } from '../tools/delegate.js';
import { relaxAdvertisedSchema } from '../utils/normalize-arguments.js';

/** Runs fn with CLIs that report the model and effort they were started with. */
async function withFakeClis(fn: (dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'difficulty-'));
  const keys = ['CODEX_CLI_PATH', 'AGY_CLI_PATH', 'CLAUDE_CLI_PATH', 'AGENT_DELEGATION_DEPTH'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const fake = (name: string, body: string) => {
    const script = path.join(dir, `${name}.cjs`);
    fs.writeFileSync(script, body);
    const win = process.platform === 'win32';
    const file = path.join(dir, name + (win ? '.cmd' : ''));
    fs.writeFileSync(file, win ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    return file;
  };
  try {
    process.env.AGENT_DELEGATION_DEPTH = '0';
    process.env.CODEX_CLI_PATH = fake('codex', "console.log('ARGS ' + process.argv.slice(2).join(' '));");
    process.env.CLAUDE_CLI_PATH = fake('claude', "console.log(JSON.stringify({ result: 'ARGS ' + process.argv.slice(2).join(' ') }));");
    process.env.AGY_CLI_PATH = fake('agy', `
let model = '';
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  const send = (o) => console.log(JSON.stringify({ jsonrpc: '2.0', ...o }));
  if (m.method === 'session/set_model') model = m.params.modelId;
  if (m.method === 'session/prompt') send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'MODEL ' + model } } } });
  send({ id: m.id, result: m.method === 'session/new' ? { sessionId: 's' } : m.method === 'session/prompt' ? { stopReason: 'end_turn' } : { protocolVersion: 1 } });
}).on('close', () => process.exit(0));`);
    clearExecutableCache();
    await fn(dir);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearExecutableCache();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

const base = { sandbox: 'read-only', balanceQuota: false, fallbackAgent: 'none' } as const;

test('each difficulty starts every CLI with its model and effort', async () => {
  await withFakeClis(async (workDir) => {
    const run = async (o: Partial<DelegateOptions>) => {
      const res = await delegateTask({ prompt: 'x', workDir, ...base, ...o });
      return res.output || res.stdout;
    };
    for (const difficulty of DIFFICULTIES) {
      for (const agent of ['agy', 'codex', 'claude'] as AgentName[]) {
        const { model, effort } = DIFFICULTY_MODELS[difficulty][agent];
        const out = await run({ agent, difficulty });
        if (agent === 'agy') assert.match(out, new RegExp(`MODEL ${model}-${effort}`));
        else assert.ok(out.includes(model) && new RegExp(`effort\\W+${effort}`).test(out), `${difficulty}/${agent}: ${out}`);
      }
    }
    assert.match(await run({ agent: 'agy', difficulty: 'easy', agyModel: 'Gemini Neon (High)' }), /MODEL gemini-4-neon-high/);
    assert.match(await run({ agent: 'codex', difficulty: 'easy', codexModel: 'gpt-6.2-sol' }), /gpt-6\.2-sol/);

    const batch = await delegateParallel({ tasks: ['a', 'b'], agent: 'codex', workDir, ...base, difficulty: ['easy', 'expert'] });
    assert.match(batch[0].output, /gpt-6-luna/);
    assert.match(batch[1].output, /gpt-6\.2-sol/);
  });
});

test('delegate_parallel rejects a difficulty list of the wrong length', async () => {
  const res = await handleDelegateParallel({ tasks: ['a', 'b'], difficulty: ['easy'], work_dir: os.tmpdir(), async: false });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /1 entries for 2 tasks/);
});

test('difficulty is advertised as required but may be omitted', () => {
  const schema = relaxAdvertisedSchema('delegate_task', zodToJsonSchema(delegateTaskSchema, { target: 'openApi3' }) as any);
  assert.ok(schema.required.includes('difficulty'));
  assert.equal(delegateTaskSchema.parse({ prompt: 'x', work_dir: 'D:/x' }).difficulty, undefined);
});

test('every model in the table has a rate, and a higher level never costs less', () => {
  for (const agent of ['agy', 'codex', 'claude'] as AgentName[]) {
    const prices = DIFFICULTIES.map((level) => MODEL_RATES[DIFFICULTY_MODELS[level][agent].model].output);
    assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  }
});

test('worker slots follow the tightest quota window', () => {
  const report = (agent: AgentName, left: number, availability = 'available', name = agent as string) =>
    ({ agent, availability, windows: [{ name, remainingPercent: left, usedPercent: 100 - left }] }) as AgentQuotaReport;
  const slots = (codex: number, agy: number, claude: number) =>
    recommendWorkerSlots([report('codex', codex), report('agy', agy), report('claude', claude)], 'claude');
  assert.deepEqual(slots(90, 50, 80), { codex: 6, agy: 6, claude: 12 });
  assert.deepEqual(slots(30, 15, 30), { codex: 4, agy: 2, claude: 8 });
  assert.deepEqual(slots(60, 0, 20), { codex: 6, agy: 0, claude: 0 });
  // Nobody else can work, so the host does a little until it is really empty.
  assert.deepEqual(slots(10, 0, 8), { codex: 0, agy: 0, claude: 4 });
  assert.deepEqual(slots(10, 0, 0), { codex: 0, agy: 0, claude: 0 });
  const unreadable = [report('codex', 90, 'logged_out'), report('claude', 0, 'unavailable')];
  assert.deepEqual(recommendWorkerSlots(unreadable, 'claude'), { codex: 0, agy: 0, claude: 12 });
});
