import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { delegateTask, DelegateOptions } from '../services/dispatcher/delegate-service.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import { EXIT_CODES } from '../core/types.js';

// Each fake writes `<name>.launched` only on a real task run, never on a quota read.
function writeExecutable(dir: string, name: string, scriptBody: string): string {
  const script = path.join(dir, `${name}.cjs`);
  fs.writeFileSync(script, scriptBody, 'utf8');
  const executable = path.join(dir, name + (process.platform === 'win32' ? '.cmd' : ''));
  fs.writeFileSync(
    executable,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`
      : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 }
  );
  return executable;
}

function makeFakeCodex(dir: string, remainingPercent: number): string {
  return writeExecutable(
    dir,
    'codex',
    `
const fs = require('node:fs');
if (process.argv[2] === 'app-server') {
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
      if (msg.id === 0) {
        process.stdout.write(JSON.stringify({ id: 0, result: {} }) + '\\n');
      } else if (msg.id === 1) {
        const primary = { usedPercent: ${100 - remainingPercent}, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 };
        process.stdout.write(JSON.stringify({ id: 1, result: { rateLimits: { primary } } }) + '\\n');
        setTimeout(() => process.exit(0), 20);
      }
    }
  });
  return;
}
fs.writeFileSync(${JSON.stringify(path.join(dir, 'codex.launched'))}, '', 'utf8');
process.stdout.write('CODEX_RAN\\n');
process.exit(0);
`
  );
}

function makeFakeAgy(dir: string): string {
  return writeExecutable(
    dir,
    'agy',
    `
const fs = require('node:fs');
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
    else if (msg.method === 'session/set_model' || msg.method === 'session/set_mode') reply({});
    else if (msg.method === 'session/prompt') {
      fs.writeFileSync(${JSON.stringify(path.join(dir, 'agy.launched'))}, '', 'utf8');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'AGY_RAN' } } } }) + '\\n');
      reply({ stopReason: 'end_turn' });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`
  );
}

function makeFakeClaude(dir: string): string {
  return writeExecutable(
    dir,
    'claude',
    `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'claude.launched'))}, '', 'utf8');
process.stdout.write(JSON.stringify({ result: 'CLAUDE_RAN' }) + '\\n');
process.exit(0);
`
  );
}

/** Runs one read-only delegation on a Claude host with a healthy host provider. */
async function run(
  quota: { agy: number; codex: number },
  options: Partial<DelegateOptions>
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'external-only-'));
  const keys = ['DELEGATION_HOST', 'AGENT_DELEGATION_DEPTH', 'CODEX_CLI_PATH', 'AGY_CLI_PATH', 'CLAUDE_CLI_PATH', 'FAKE_CLAUDE_STATUS_RESPONSE', 'FAKE_AGY_CLI_USAGE_OUTPUT', 'FAKE_AGY_STATUS_RESPONSE'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.DELEGATION_HOST = 'claude';
    process.env.AGENT_DELEGATION_DEPTH = '0';
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, quota.codex);
    process.env.AGY_CLI_PATH = makeFakeAgy(dir);
    process.env.CLAUDE_CLI_PATH = makeFakeClaude(dir);
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = JSON.stringify({ five_hour: { utilization: 10 }, seven_day: { utilization: 10 } });
    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = `Gemini Models Weekly Limit Remaining ${quota.agy}% 2027-10-10T00:00:00Z\nGemini Models Five Hour Limit Remaining ${quota.agy}% 2027-10-04T05:00:00Z`;
    delete process.env.FAKE_AGY_STATUS_RESPONSE;
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({ prompt: 'do work', sandbox: 'read-only', workDir: dir, ...options });
    const launched = ['agy', 'codex', 'claude'].filter((name) => fs.existsSync(path.join(dir, `${name}.launched`)));
    return { result, launched };
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearExecutableCache();
    clearQuotaCache();
    // A quota reader that is still exiting can hold the directory on Windows.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

test('external_only: both externals depleted returns 75 and launches nothing', async () => {
  const { result, launched } = await run({ agy: 0, codex: 5 }, { externalOnly: true });

  assert.equal(result.exitCode, EXIT_CODES.ALL_DEPLETED);
  assert.match(result.stderr, /No external CLI has quota \(agy: 0% remaining, codex: 5% remaining\)/);
  assert.deepEqual(result.attempts, []);
  assert.equal(result.completion, 'unknown');
  assert.equal(result.rounds, 0);
  assert.deepEqual(launched, []);
});

test('external_only: a depleted primary hands over to the other external CLI', async () => {
  const { result, launched } = await run({ agy: 85, codex: 0 }, { externalOnly: true, agent: 'codex' });

  assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
  assert.equal(result.usedAgent, 'agy');
  assert.deepEqual(launched, ['agy']);
});

test('external_only: an explicitly named host provider is not used', async () => {
  const { result, launched } = await run(
    { agy: 85, codex: 85 },
    { externalOnly: true, agent: 'claude', fallbackAgent: 'claude' }
  );

  assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
  assert.equal(result.usedAgent, 'codex');
  assert.deepEqual(launched, ['codex']);
});

test('external_only off: the host provider still takes over when both externals are depleted', async () => {
  const { result, launched } = await run({ agy: 0, codex: 0 }, {});

  assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
  assert.equal(result.usedAgent, 'claude');
  assert.deepEqual(launched, ['claude']);
});
