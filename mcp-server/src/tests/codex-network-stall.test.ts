import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { invokeCodex, NetworkStallDetector } from '../services/invokers/codex-invoker.js';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { clearExecutableCache } from '../core/executables.js';
import { makeFakeAcpCli } from './helpers/fake-acp.js';

test('假 CLI 的網路停滯、進度、停用、取消、備援與執行緒旗標', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-fake-'));
  const old = { ...process.env };
  try {
    const script = path.join(dir, 'fake.cjs');
    fs.writeFileSync(script, `const mode = process.argv.at(-1);
if (mode === 'flags') { console.log(JSON.stringify(process.argv)); }
else if (mode === 'websocket') { console.error('failed to connect to Responses WebSocket'); setTimeout(() => console.log('success'), 1200); }
else { const wait = () => console.error('ERROR: Reconnecting... waiting for network'); process.stderr.write('ERROR: Reconnecting... waiting for net'); setTimeout(() => process.stderr.write('work\\n'), 30); if (mode === 'progress') setTimeout(() => console.log('progress'), 150); if (mode !== 'recovers') { setTimeout(wait, 600); setTimeout(wait, 1200); } setTimeout(() => { console.log('success'); process.exit(0); }, 1800); }`);
    const cli = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    fs.writeFileSync(cli, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.CODEX_CLI_PATH = cli;
    process.env.AGY_CLI_PATH = makeFakeAcpCli(dir, { name: 'agy', output: 'fallback success' });
    process.env.AGENT_DELEGATION_DEPTH = '0';
    process.env.AGENT_DELEGATION_NETWORK_STALL_SEC = '1';
    clearExecutableCache();
    const run = (prompt: string, extra = {}) => invokeCodex({ prompt, codexPath: cli, workDir: dir, ...extra });
    const stalled = await run('stall');
    assert.equal(stalled.exitCode, 79);
    assert.equal(stalled.cancelled, undefined);
    assert.match(stalled.stderr, /^Codex could not reach its API endpoint for at least 1s/);
    assert.equal((await run('progress')).exitCode, 0);
    assert.equal((await run('websocket')).exitCode, 0);
    // One retry line, then silence longer than the limit: the network came back and the model is thinking.
    const recovered = await run('recovers');
    assert.equal(recovered.exitCode, 0);
    assert.match(recovered.output!, /success/);
    process.env.AGENT_DELEGATION_NETWORK_STALL_SEC = '0';
    assert.equal((await run('stall')).exitCode, 0);
    process.env.AGENT_DELEGATION_NETWORK_STALL_SEC = '1';
    const controller = new AbortController();
    const cancelled = run('stall', { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    assert.equal((await cancelled).exitCode, 130);
    const timedOut = await run('stall', { timeoutSec: 0.2 });
    assert.equal(timedOut.timedOut, true);
    const fallback = await delegateTask({ prompt: 'stall', agent: 'codex', fallbackAgent: 'agy', balanceQuota: false, workDir: dir });
    assert.equal(fallback.usedAgent, 'agy');
    assert.equal(fallback.exitCode, 0);
    assert.match((await run('flags')).stdout, /--ephemeral/);
    assert.doesNotMatch((await run('flags', { ephemeral: false })).stdout, /--ephemeral/);
  } finally {
    for (const key of ['CODEX_CLI_PATH', 'AGY_CLI_PATH', 'AGENT_DELEGATION_DEPTH', 'AGENT_DELEGATION_NETWORK_STALL_SEC']) {
      if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
    }
    clearExecutableCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('斷線偵測只在再次出現重連訊息時判定，且開始工作後不再觸發', () => {
  const waiting = 'ERROR: Reconnecting... waiting for network\n';
  const make = () => {
    const state = { now: 0, stalls: 0 };
    const detector = new NetworkStallDetector(90, () => { state.stalls++; }, () => state.now);
    return { state, at: (sec: number, text: string) => { state.now = sec * 1000; detector.write('stderr', text); } };
  };
  const outage = make();
  for (const sec of [0, 18, 41, 74]) outage.at(sec, waiting);
  assert.equal(outage.state.stalls, 0);
  outage.at(115, waiting);
  outage.at(170, waiting);
  assert.equal(outage.state.stalls, 1);
  const working = make();
  working.at(0, waiting);
  working.at(30, 'codex\n');
  working.at(200, waiting);
  assert.equal(working.state.stalls, 0);
});
