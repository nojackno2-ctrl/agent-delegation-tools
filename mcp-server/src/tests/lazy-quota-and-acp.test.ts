import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import { runAcpPrompt } from '../core/acp-client.js';
import { EXIT_CODES } from '../core/types.js';

// Healthy, so only the routing rules (not missing credentials) can keep Claude out.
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

function makeFakeAgyWithMarker(
  dir: string,
  options: { markerFile: string; usageOutput: string; output?: string }
): string {
  const cfg = JSON.stringify({
    markerFile: options.markerFile,
    usageOutput: options.usageOutput,
    output: options.output ?? 'AGY_FAILOVER_OK',
  });
  return writeExecutable(
    dir,
    'agy',
    `
const fs = require('node:fs');
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('/usage') || args.includes('usage') || args.includes('-p')) {
  fs.writeFileSync(cfg.markerFile, args.join(' '), 'utf8');
  process.stdout.write(cfg.usageOutput + '\\n');
  process.exit(0);
}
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
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cfg.output } } } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
    } else if (msg.method === 'session/cancel') {
      process.exit(0);
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`
  );
}

function makeFakeClaudeWithMarker(dir: string, markerFile: string): string {
  const cfg = JSON.stringify({ markerFile });
  return writeExecutable(
    dir,
    'claude',
    `
const fs = require('node:fs');
const cfg = ${cfg};
const args = process.argv.slice(2);
if (args.includes('/usage') || args.includes('usage')) {
  process.stdout.write('Session limit 10% used (90% remaining)\\n');
  process.exit(0);
}
fs.writeFileSync(cfg.markerFile, 'CLAUDE_WAS_LAUNCHED', 'utf8');
process.stdout.write(JSON.stringify({ result: 'CLAUDE_SHOULD_NOT_RUN' }) + '\\n');
process.exit(0);
`
  );
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('lazy quota: healthy Codex primary succeeds without invoking AGY quota reader', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-quota-ok-'));
  const agyMarker = path.join(dir, 'agy-usage-called.txt');
  // The AGY reader is the only caller of execFile, so any call here is a /usage read.
  const execFile = t.mock.method(childProcess, 'execFile', (...args: any[]) => {
    args.at(-1)(new Error('AGY /usage must not be read'), '', '');
    return { stdin: { end() {} } } as any;
  });
  const saved = {
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    AGY_CLI_PATH: process.env.AGY_CLI_PATH,
    CLAUDE_CLI_PATH: process.env.CLAUDE_CLI_PATH,
    AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
    FAKE_CLAUDE_STATUS_RESPONSE: process.env.FAKE_CLAUDE_STATUS_RESPONSE,
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
    FAKE_AGY_STATUS_RESPONSE: process.env.FAKE_AGY_STATUS_RESPONSE,
  };
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, { remainingPercent: 80, runExitCode: 0, runStdout: 'codex ok' });
    process.env.AGY_CLI_PATH = makeFakeAgyWithMarker(dir, {
      markerFile: agyMarker,
      usageOutput: 'Gemini Models Weekly Limit Remaining 85% 2026-10-10T00:00:00Z',
    });
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';
    delete process.env.FAKE_AGY_CLI_USAGE_OUTPUT;
    delete process.env.FAKE_AGY_STATUS_RESPONSE;
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({
      prompt: 'do work',
      agent: 'codex',
      balanceQuota: true,
      workDir: dir,
    });

    assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(result.usedAgent, 'codex');
    assert.equal(execFile.mock.callCount(), 0, 'AGY quota reader must not be invoked when Codex primary is healthy');
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lazy quota: healthy Codex fails with quota exhausted and AGY unhealthy does not launch claude', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-quota-no-claude-'));
  const agyMarker = path.join(dir, 'agy-usage-called.txt');
  const claudeMarker = path.join(dir, 'claude-launched.txt');
  const saved = {
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    AGY_CLI_PATH: process.env.AGY_CLI_PATH,
    CLAUDE_CLI_PATH: process.env.CLAUDE_CLI_PATH,
    AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
    FAKE_CLAUDE_STATUS_RESPONSE: process.env.FAKE_CLAUDE_STATUS_RESPONSE,
  };
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, {
      remainingPercent: 80,
      runExitCode: 1,
      runStderr: "You've hit your usage limit",
    });
    process.env.AGY_CLI_PATH = makeFakeAgyWithMarker(dir, {
      markerFile: agyMarker,
      usageOutput: 'Gemini Models Weekly Limit Remaining 0% 2027-10-10T00:00:00Z',
    });
    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = 'Gemini Models Weekly Limit Remaining 0% 2027-10-10T00:00:00Z\nGemini Models Five Hour Limit Remaining 0% 2027-10-04T05:00:00Z';
    process.env.CLAUDE_CLI_PATH = makeFakeClaudeWithMarker(dir, claudeMarker);
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({
      prompt: 'do work',
      agent: 'codex',
      balanceQuota: true,
      workDir: dir,
    });

    assert.equal(result.exitCode, EXIT_CODES.QUOTA_EXCEEDED);
    assert.equal(result.usedAgent, 'codex');
    assert.equal(fs.existsSync(claudeMarker), false, 'claude host provider must not be launched');
    assert.deepEqual(result.attempts.map((a) => a.agent), ['codex']);
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lazy quota: healthy Codex fails with quota exhausted and AGY healthy fails over to AGY', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-quota-failover-'));
  const agyMarker = path.join(dir, 'agy-usage-called.txt');
  const saved = {
    CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
    AGY_CLI_PATH: process.env.AGY_CLI_PATH,
    AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
    FAKE_AGY_CLI_USAGE_OUTPUT: process.env.FAKE_AGY_CLI_USAGE_OUTPUT,
    FAKE_CLAUDE_STATUS_RESPONSE: process.env.FAKE_CLAUDE_STATUS_RESPONSE,
  };
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, {
      remainingPercent: 80,
      runExitCode: 1,
      runStderr: "You've hit your usage limit",
    });
    process.env.AGY_CLI_PATH = makeFakeAgyWithMarker(dir, {
      markerFile: agyMarker,
      usageOutput: 'Gemini Models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z',
      output: 'AGY_FAILOVER_OK',
    });
    process.env.FAKE_AGY_CLI_USAGE_OUTPUT = 'Gemini Models Weekly Limit Remaining 85% 2027-10-10T00:00:00Z\nGemini Models Five Hour Limit Remaining 85% 2027-10-04T05:00:00Z';
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({
      prompt: 'do work',
      agent: 'codex',
      balanceQuota: true,
      workDir: dir,
    });

    assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(result.usedAgent, 'agy');
    assert.equal(result.output, 'AGY_FAILOVER_OK');
    assert.deepEqual(result.attempts.map((a) => [a.agent, a.exitCode]), [
      ['codex', EXIT_CODES.QUOTA_EXCEEDED],
      ['agy', EXIT_CODES.SUCCESS],
    ]);
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('acp client parses a JSON-RPC line split across many small chunks including multi-byte UTF-8', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-chunked-'));
  const savedDepth = process.env.AGENT_DELEGATION_DEPTH;
  try {
    process.env.AGENT_DELEGATION_DEPTH = '0';
    const expectedText = 'hello-🚀-' + 'x'.repeat(300) + '-end';
    const cli = writeExecutable(
      dir,
      'chunked-acp',
      `
const expectedText = ${JSON.stringify(expectedText)};
const writeInChunks = (obj) => {
  const raw = Buffer.from(JSON.stringify(obj) + '\\n', 'utf8');
  let offset = 0;
  while (offset < raw.length) {
    const end = Math.min(offset + 7, raw.length);
    process.stdout.write(raw.subarray(offset, end));
    offset = end;
  }
};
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
      writeInChunks({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
    } else if (msg.method === 'session/new') {
      writeInChunks({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'chunk-s1' } });
    } else if (msg.method === 'session/prompt') {
      writeInChunks({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'chunk-s1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: expectedText } },
        },
      });
      writeInChunks({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    } else if (msg.method === 'session/cancel') {
      process.exit(0);
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`
    );

    const res = await runAcpPrompt({
      executable: cli,
      args: [],
      cwd: dir,
      prompt: 'test',
      timeoutMs: 10_000,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.stdout, expectedText);
  } finally {
    if (savedDepth === undefined) delete process.env.AGENT_DELEGATION_DEPTH;
    else process.env.AGENT_DELEGATION_DEPTH = savedDepth;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lazy quota: an explicit fallback runs before any other quota is read', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-quota-explicit-'));
  const execFile = t.mock.method(childProcess, 'execFile', (...args: any[]) => {
    args.at(-1)(new Error('AGY /usage must not be read'), '', '');
    return { stdin: { end() {} } } as any;
  });
  const keys = ['CODEX_CLI_PATH', 'AGY_CLI_PATH', 'AGENT_DELEGATION_DEPTH', 'FAKE_CLAUDE_STATUS_RESPONSE', 'FAKE_AGY_CLI_USAGE_OUTPUT', 'FAKE_AGY_STATUS_RESPONSE'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.CODEX_CLI_PATH = makeFakeCodex(dir, { remainingPercent: 80, runExitCode: 1, runStderr: "You've hit your usage limit" });
    process.env.AGY_CLI_PATH = makeFakeAgyWithMarker(dir, { markerFile: path.join(dir, 'marker.txt'), usageOutput: '' });
    process.env.FAKE_CLAUDE_STATUS_RESPONSE = HEALTHY_CLAUDE_USAGE;
    process.env.AGENT_DELEGATION_DEPTH = '0';
    delete process.env.FAKE_AGY_CLI_USAGE_OUTPUT;
    delete process.env.FAKE_AGY_STATUS_RESPONSE;
    clearExecutableCache();
    clearQuotaCache();

    const result = await delegateTask({ prompt: 'do work', agent: 'codex', fallbackAgent: 'agy', workDir: dir });

    assert.deepEqual(result.attempts.map((a) => a.agent), ['codex', 'agy']);
    assert.equal(result.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(execFile.mock.callCount(), 0);
  } finally {
    restoreEnv(saved);
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
