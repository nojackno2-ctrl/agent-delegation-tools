import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { clearExecutableCache } from '../core/executables.js';
import {
  agyQuotaPool,
  clearQuotaCache,
  evaluateProviderHealth,
  getAgentQuota,
  markProviderDepleted,
} from '../services/quota/quota-service.js';
import { AgentQuotaReport, EXIT_CODES } from '../core/types.js';

const HEALTHY_CLAUDE_USAGE = JSON.stringify({ five_hour: { utilization: 10 }, seven_day: { utilization: 10 } });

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

function makeFakeCodex(
  dir: string,
  options: { remainingPercent: number; runExitCode: number; runStdout?: string; runStderr?: string }
): string {
  const usedPercent = 100 - options.remainingPercent;
  const cfg = JSON.stringify({
    usedPercent,
    runExitCode: options.runExitCode,
    runStdout: options.runStdout ?? '',
    runStderr: options.runStderr ?? '',
  });
  return writeExecutable(
    dir,
    'codex',
    `
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args[0] === 'app-server') {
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
        process.stdout.write(JSON.stringify({
          id: 1,
          result: {
            rateLimits: {
              primary: { usedPercent: cfg.usedPercent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 },
            },
          },
        }) + '\\n');
        setTimeout(() => process.exit(0), 20);
      }
    }
  });
  return;
}
if (cfg.runStdout) process.stdout.write(cfg.runStdout + '\\n');
if (cfg.runStderr) process.stderr.write(cfg.runStderr + '\\n');
process.exit(cfg.runExitCode);
`
  );
}

function makeFakeAgy(
  dir: string,
  options: { output?: string; errorMessage?: string }
): string {
  const cfg = JSON.stringify({
    output: options.output ?? 'AGY_OK',
    errorMessage: options.errorMessage ?? null,
  });
  return writeExecutable(
    dir,
    'agy',
    `
const cfg = ${cfg};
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
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-acp', version: '1.0.0' } } }) + '\\n');
    } else if (msg.method === 'session/new') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', models: { availableModels: [], currentModelId: 'm1' }, modes: { currentModeId: 'default', availableModes: [] } } }) + '\\n');
    } else if (msg.method === 'session/set_model' || msg.method === 'session/set_mode') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
    } else if (msg.method === 'session/prompt') {
      if (cfg.errorMessage) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: cfg.errorMessage } }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cfg.output } } } }) + '\\n');
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
      }
    } else if (msg.method === 'session/cancel') {
      process.exit(0);
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`
  );
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('agyQuotaPool classifies known model families and returns null for unknown', () => {
  const cases: Array<[string | undefined, 'Gemini' | 'Claude / GPT' | null]> = [
    ['gemini-helium', 'Gemini'],
    ['Orchestrator (Neon)', 'Gemini'],
    ['opus 5.5', 'Claude / GPT'],
    ['claude-sonnet-5-5', 'Claude / GPT'],
    ['gpt-oss-120b-medium', 'Claude / GPT'],
    ['mystery', null],
    [undefined, null],
  ];
  for (const [model, expected] of cases) {
    assert.equal(agyQuotaPool(model), expected, `model=${String(model)}`);
  }
});

test('evaluateProviderHealth respects AGY quota pools for both window name formats and falls back otherwise', () => {
  const cliReport: AgentQuotaReport = {
    agent: 'agy',
    availability: 'available',
    observedAt: new Date().toISOString(),
    message: '',
    windows: [
      { name: 'agy (Gemini) 7d', remainingPercent: 85, usedPercent: 15 },
      { name: 'agy (Gemini) 5h', remainingPercent: 70, usedPercent: 30 },
      { name: 'agy (Claude / GPT) 7d', remainingPercent: 0, usedPercent: 100 },
      { name: 'agy (Claude / GPT) 5h', remainingPercent: 5, usedPercent: 95 },
    ],
  };
  assert.equal(evaluateProviderHealth(cliReport, 'gemini-helium').available, true);
  assert.equal(evaluateProviderHealth(cliReport, 'gemini-helium').minRemainingPercent, 70);
  assert.equal(evaluateProviderHealth(cliReport, 'opus 5.5').available, false);
  assert.equal(evaluateProviderHealth(cliReport, 'opus 5.5').minRemainingPercent, 0);
  assert.equal(evaluateProviderHealth(cliReport, 'mystery').available, false);
  assert.equal(evaluateProviderHealth(cliReport, 'mystery').minRemainingPercent, 0);
  assert.equal(evaluateProviderHealth(cliReport).available, false);
  assert.equal(evaluateProviderHealth(cliReport).minRemainingPercent, 0);

  const rpcReport: AgentQuotaReport = {
    agent: 'agy',
    availability: 'available',
    observedAt: new Date().toISOString(),
    message: '',
    windows: [
      { name: 'agy (Gemini)', remainingPercent: 90, usedPercent: 10 },
      { name: 'agy (Claude / GPT)', remainingPercent: 0, usedPercent: 100 },
    ],
  };
  assert.equal(evaluateProviderHealth(rpcReport, 'Orchestrator (Neon)').available, true);
  assert.equal(evaluateProviderHealth(rpcReport, 'Orchestrator (Neon)').minRemainingPercent, 90);
  assert.equal(evaluateProviderHealth(rpcReport, 'claude-sonnet-5-5').available, false);
  assert.equal(evaluateProviderHealth(rpcReport, 'claude-sonnet-5-5').minRemainingPercent, 0);

  const unnamedReport: AgentQuotaReport = {
    agent: 'agy',
    availability: 'available',
    observedAt: new Date().toISOString(),
    message: '',
    windows: [
      { name: 'agy 7d', remainingPercent: 50, usedPercent: 50 },
    ],
  };
  assert.equal(evaluateProviderHealth(unnamedReport, 'gemini-helium').available, true);
  assert.equal(evaluateProviderHealth(unnamedReport, 'gemini-helium').minRemainingPercent, 50);
});

test('delegateTask routes AGY based on the selected model quota pool', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pools-route-'));
  const saved = {
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    AGY_CLI_PATH: process.env.AGY_CLI_PATH,
    AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
    FAKE_CLAUDE_STATUS_RESPONSE: process.env.FAKE_CLAUDE_STATUS_RESPONSE,
  };
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, { remainingPercent: 80, runExitCode: 0, runStdout: 'CODEX_OK' });
    process.env.AGY_CLI_PATH = makeFakeAgy(dir, { output: 'AGY_OK' });
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';

    const geminiHealthyUsage = [
      'Gemini Models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z',
      'Gemini Models Five Hour Limit Remaining 85% 2027-10-10T00:00:00Z',
      'Claude and GPT models Weekly Limit Remaining 0% 2027-10-10T00:00:00Z',
      'Claude and GPT models Five Hour Limit Remaining 0% 2027-10-10T00:00:00Z',
    ].join('\n');

    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = geminiHealthyUsage;
    clearExecutableCache();
    clearQuotaCache();

    const r1 = await delegateTask({ prompt: 'do work', agent: 'agy', workDir: dir });
    assert.equal(r1.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(r1.usedAgent, 'agy');

    clearQuotaCache();
    const r2 = await delegateTask({ prompt: 'do work', agent: 'agy', agyModel: 'opus 5.5', workDir: dir });
    assert.equal(r2.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(r2.usedAgent, 'codex');

    const claudeHealthyUsage = [
      'Gemini Models Weekly Limit Remaining 0% 2027-10-10T00:00:00Z',
      'Gemini Models Five Hour Limit Remaining 0% 2027-10-10T00:00:00Z',
      'Claude and GPT models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z',
      'Claude and GPT models Five Hour Limit Remaining 85% 2027-10-10T00:00:00Z',
    ].join('\n');

    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = claudeHealthyUsage;
    clearQuotaCache();

    const r3 = await delegateTask({ prompt: 'do work', agent: 'agy', workDir: dir });
    assert.equal(r3.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(r3.usedAgent, 'codex');

    clearQuotaCache();
    const r4 = await delegateTask({ prompt: 'do work', agent: 'agy', agyModel: 'opus 5.5', workDir: dir });
    assert.equal(r4.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(r4.usedAgent, 'agy');
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AGY quota exhaustion on a Claude model only depletes the Claude / GPT pool in cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pools-deplete-'));
  const saved = {
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    AGY_CLI_PATH: process.env.AGY_CLI_PATH,
    AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
    FAKE_CLAUDE_STATUS_RESPONSE: process.env.FAKE_CLAUDE_STATUS_RESPONSE,
  };
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, { remainingPercent: 80, runExitCode: 0, runStdout: 'CODEX_OK' });
    process.env.AGY_CLI_PATH = makeFakeAgy(dir, { errorMessage: 'quota exceeded: rate limit reached' });
    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = [
      'Gemini Models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z',
      'Claude and GPT models Weekly Limit Remaining 80% 2027-10-10T00:00:00Z',
    ].join('\n');
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({
      prompt: 'do work',
      agent: 'agy',
      agyModel: 'opus 5.5',
      workDir: dir,
    });
    assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(result.usedAgent, 'codex');

    const cached = await getAgentQuota('agy');
    assert.equal(cached.availability, 'available');
    assert.equal(evaluateProviderHealth(cached, 'gemini-helium').available, true);
    assert.equal(evaluateProviderHealth(cached, 'gemini-helium').minRemainingPercent, 85);
    assert.equal(evaluateProviderHealth(cached, 'opus 5.5').available, false);
    assert.equal(evaluateProviderHealth(cached, 'opus 5.5').minRemainingPercent, 0);
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('markProviderDepleted with an AGY model and empty cache leaves the next read live', async () => {
  const saved = {
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
  };
  try {
    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = [
      'Gemini Models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z',
      'Claude and GPT models Weekly Limit Remaining 75% 2027-10-10T00:00:00Z',
    ].join('\n');
    clearQuotaCache();

    markProviderDepleted('agy', 'opus 5.5');

    const live = await getAgentQuota('agy');
    assert.equal(live.availability, 'available');
    assert.equal(evaluateProviderHealth(live, 'gemini-helium').minRemainingPercent, 85);
    assert.equal(evaluateProviderHealth(live, 'opus 5.5').minRemainingPercent, 75);
  } finally {
    restoreEnv(saved);
    clearQuotaCache();
  }
});
