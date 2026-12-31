import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { handleDelegateTask, delegateTaskSchema } from '../tools/delegate.js';
import { traceWorkSince } from '../core/handoff.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import { EXIT_CODES } from '../core/types.js';

const ENV_KEYS = ['DELEGATION_HOST', 'AGENT_DELEGATION_DEPTH', 'CODEX_CLI_PATH', 'AGY_CLI_PATH', 'CLAUDE_CLI_PATH'];
let binDir: string;
let repo: string;
let saved: Record<string, string | undefined>;

function writeExecutable(name: string, body: string): string {
  const script = path.join(binDir, `${name}.cjs`);
  fs.writeFileSync(script, body, 'utf8');
  const executable = path.join(binDir, name + (process.platform === 'win32' ? '.cmd' : ''));
  fs.writeFileSync(
    executable,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`
      : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 }
  );
  return executable;
}

/** Saves one file, reports progress on stderr, then hits the usage limit (or finishes). */
function fakeCodex(finishes: boolean): string {
  return writeExecutable('codex', `
const fs = require('node:fs'), path = require('node:path');
let prompt = '';
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(path.join(binDir, 'codex.prompt'))}, prompt + process.argv.join('\\n'));
  fs.writeFileSync(path.join(${JSON.stringify(repo)}, 'from-codex.txt'), 'codex');
  if (${finishes}) { process.stdout.write('all done\\nDELEGATION_STATUS: complete\\n'); return; }
  process.stderr.write("CODEX_PROGRESS step 1 finished, step 2 remains\\nERROR: You've hit your usage limit.\\n");
  process.exitCode = 1;
});
`);
}

/** Same for AGY, whose cut-off turn ends normally with the quota notice as its last line. */
function fakeAgy(finishes: boolean): string {
  return writeExecutable('agy', `
const fs = require('node:fs'), path = require('node:path');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
    if (msg.method === 'initialize') reply({ protocolVersion: 1 });
    else if (msg.method === 'session/new') reply({ sessionId: 's1' });
    else if (msg.method === 'session/prompt') {
      fs.writeFileSync(${JSON.stringify(path.join(binDir, 'agy.prompt'))}, JSON.stringify(msg.params.prompt));
      fs.writeFileSync(path.join(${JSON.stringify(repo)}, 'from-agy.txt'), 'agy');
      const text = ${finishes}
        ? 'all done\\nDELEGATION_STATUS: complete'
        : 'AGY_PROGRESS step 1 finished, step 2 remains\\nIndividual quota reached. Please upgrade your subscription to continue.';
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }) + '\\n');
      reply({ stopReason: 'end_turn' });
    } else if (msg.id !== undefined) reply({});
  }
});
process.stdin.on('end', () => process.exit(0));
`);
}

// Long enough to reach the fake Codex over stdin; a .cmd shim cuts multi-line arguments.
const LONG_TASK = `ORIGINAL_TASK ${'x'.repeat(40_000)}`;
const promptSeenBy = (name: string) => fs.readFileSync(path.join(binDir, `${name}.prompt`), 'utf8');

describe('額度中斷後的交接', () => {
  beforeEach(() => {
    saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-bin-'));
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-repo-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    process.env.DELEGATION_HOST = 'claude';
    process.env.AGENT_DELEGATION_DEPTH = '0';
    clearExecutableCache();
    clearQuotaCache();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearExecutableCache();
    clearQuotaCache();
    for (const dir of [binDir, repo]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  for (const [first, second] of [['codex', 'agy'], ['agy', 'codex']] as const) {
    it(`${first} 做到一半斷額度，${second} 收到已改檔案與進度後接著完成`, async () => {
      process.env.CODEX_CLI_PATH = fakeCodex(first !== 'codex');
      process.env.AGY_CLI_PATH = fakeAgy(first !== 'agy');

      const res = await delegateTask({ prompt: LONG_TASK, agent: first, fallbackAgent: second, balanceQuota: false, workDir: repo });

      assert.equal(res.exitCode, EXIT_CODES.SUCCESS, res.stderr);
      assert.equal(res.usedAgent, second);
      assert.equal(res.completion, 'complete');
      const seen = promptSeenBy(second);
      assert.match(seen, /ORIGINAL_TASK/);
      assert.match(seen, new RegExp(`from-${first}\\.txt`));
      assert.match(seen, new RegExp(`${first.toUpperCase()}_PROGRESS step 1 finished`));
      assert.equal(fs.readFileSync(path.join(repo, `from-${first}.txt`), 'utf8'), first);
    });
  }

  it('兩家都斷額度時，失敗結果帶著兩家累積的交接內容', async () => {
    process.env.CODEX_CLI_PATH = fakeCodex(false);
    process.env.AGY_CLI_PATH = fakeAgy(false);

    const response = await handleDelegateTask(
      delegateTaskSchema.parse({ prompt: 'ORIGINAL_TASK', agent: 'codex', fallback_agent: 'agy', balance_quota: false, external_only: true, work_dir: repo, async: false })
    );

    assert.equal(response.isError, true);
    const handoff = response.content[0].text.split('Hand-off for the next worker:')[1];
    for (const part of ['from-codex.txt', 'CODEX_PROGRESS', 'from-agy.txt', 'AGY_PROGRESS', 'Full log:']) {
      assert.ok(handoff.includes(part), `missing ${part} in:\n${handoff}`);
    }
  });

  it('唯讀任務失敗不產生交接內容', async () => {
    process.env.CODEX_CLI_PATH = fakeCodex(false);
    const res = await delegateTask({ prompt: 'x', sandbox: 'read-only', agent: 'codex', fallbackAgent: 'none', balanceQuota: false, workDir: repo });
    assert.equal(res.handoff, undefined);
  });

  it('只列出執行期間動過的檔案，含非 ASCII 檔名、刪除與 commit', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
    const old = new Date(Date.now() - 3_600_000);
    fs.mkdirSync(path.join(repo, 'sub'));
    for (const file of ['stale.txt', 'sub/removed.txt']) fs.writeFileSync(path.join(repo, file), 'x');
    git('add', 'sub');
    git('commit', '-q', '-m', 'before', '--date', old.toISOString());
    fs.utimesSync(path.join(repo, 'stale.txt'), old, old);

    const since = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.writeFileSync(path.join(repo, '新檔案.txt'), 'x');
    fs.rmSync(path.join(repo, 'sub/removed.txt'));

    const trace = await traceWorkSince(repo, since);
    assert.deepEqual(trace.files.sort(), ['sub/removed.txt', '新檔案.txt'].sort());
  });

  it('不是 git 儲存庫時不報錯', async () => {
    assert.deepEqual(await traceWorkSince(binDir, 0), { files: [], commits: [] });
  });
});
