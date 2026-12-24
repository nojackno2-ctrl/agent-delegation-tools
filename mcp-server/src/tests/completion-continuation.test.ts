import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EXIT_CODES } from '../core/types.js';
import { pruneRunLogs, RUN_LOG_RETENTION_MS } from '../core/logging.js';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { delegateParallel } from '../services/dispatcher/parallel-service.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import { JobRegistry } from '../services/jobs/job-registry.js';
import { JobStore } from '../services/jobs/job-store.js';
import { handleGetJobResult, handleGetJobStatus } from '../tools/jobs.js';
import { delegateParallelSchema, delegateTaskSchema, handleDelegateParallel, handleDelegateTask } from '../tools/delegate.js';
import { handleInvokeCodex } from '../tools/invokers.js';
import { presentJobResult, presentJobStatus, presentSyncParallel } from '../tools/job-presenter.js';
import { makeFakeAcpCli } from './helpers/fake-acp.js';

interface ScriptedStep {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  delayMs?: number;
}

function makeScriptedCodex(dir: string, steps: ScriptedStep[], stateFile: string, promptsFile: string): string {
  const script = path.join(dir, 'codex-scripted.cjs');
  const cfg = JSON.stringify({ steps, stateFile, promptsFile });
  fs.writeFileSync(
    script,
    `
const fs = require('node:fs');
const cfg = ${cfg};
let idx = 0;
if (fs.existsSync(cfg.stateFile)) {
  idx = JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8')).count || 0;
}
const step = cfg.steps[Math.min(idx, cfg.steps.length - 1)] || {};
fs.writeFileSync(cfg.stateFile, JSON.stringify({ count: idx + 1 }), 'utf8');

let prompt = '';
const args = process.argv.slice(2);
if (args.includes('-')) {
  prompt = fs.readFileSync(0, 'utf8');
} else {
  prompt = args.at(-1) || '';
}
const prev = fs.existsSync(cfg.promptsFile) ? JSON.parse(fs.readFileSync(cfg.promptsFile, 'utf8')) : [];
prev.push(prompt);
fs.writeFileSync(cfg.promptsFile, JSON.stringify(prev), 'utf8');

const finish = () => {
  if (step.stdout) process.stdout.write(step.stdout);
  if (step.stderr) process.stderr.write(step.stderr);
  process.exit(step.exitCode ?? 0);
};
if (step.delayMs && step.delayMs > 0) setTimeout(finish, step.delayMs);
else finish();
`,
    'utf8'
  );
  const bin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
  fs.writeFileSync(
    bin,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`
      : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 }
  );
  return bin;
}

function makeScriptedAgy(dir: string, steps: ScriptedStep[], stateFile: string, promptsFile: string): string {
  const script = path.join(dir, 'agy-scripted.cjs');
  const cfg = JSON.stringify({ steps, stateFile, promptsFile });
  fs.writeFileSync(
    script,
    `
const fs = require('node:fs');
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
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-agy', version: '1.0' } } }) + '\\n');
    } else if (msg.method === 'session/new') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1', models: { availableModels: [], currentModelId: 'm1' }, modes: { currentModeId: 'default', availableModes: [] } } }) + '\\n');
    } else if (msg.method === 'session/set_model' || msg.method === 'session/set_mode') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
    } else if (msg.method === 'session/prompt') {
      let stepIdx = 0;
      if (fs.existsSync(cfg.stateFile)) stepIdx = JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8')).count || 0;
      const step = cfg.steps[Math.min(stepIdx, cfg.steps.length - 1)] || {};
      fs.writeFileSync(cfg.stateFile, JSON.stringify({ count: stepIdx + 1 }), 'utf8');
      const promptText = (msg.params?.prompt || []).map((p) => p.text || '').join('');
      const prev = fs.existsSync(cfg.promptsFile) ? JSON.parse(fs.readFileSync(cfg.promptsFile, 'utf8')) : [];
      prev.push(promptText);
      fs.writeFileSync(cfg.promptsFile, JSON.stringify(prev), 'utf8');
      const finish = () => {
        if (step.stdout) {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.stdout } } },
          }) + '\\n');
        }
        if (step.stderr) process.stderr.write(step.stderr);
        if ((step.exitCode ?? 0) !== 0) process.exit(step.exitCode);
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }) + '\\n');
      };
      if (step.delayMs && step.delayMs > 0) setTimeout(finish, step.delayMs);
      else finish();
    } else if (msg.method === 'session/cancel') {
      process.exit(0);
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`,
    'utf8'
  );
  const bin = path.join(dir, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  fs.writeFileSync(
    bin,
    process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`
      : `#!/bin/sh\n"${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 }
  );
  return bin;
}

function readPrompts(promptsFile: string): string[] {
  if (!fs.existsSync(promptsFile)) return [];
  return JSON.parse(fs.readFileSync(promptsFile, 'utf8'));
}

describe('Completion contract and auto-continuation', () => {
  let tmpDir: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-test-'));
    savedEnv = {
      CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
      AGY_CLI_PATH: process.env.AGY_CLI_PATH,
      AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
      AGENT_DELEGATION_MAX_CONTINUATIONS: process.env.AGENT_DELEGATION_MAX_CONTINUATIONS,
      AGENT_DELEGATION_LOG_DIR: process.env.AGENT_DELEGATION_LOG_DIR,
    };
    process.env.AGENT_DELEGATION_DEPTH = '0';
    process.env.AGENT_DELEGATION_LOG_DIR = path.join(tmpDir, 'logs');
    delete process.env.AGENT_DELEGATION_MAX_CONTINUATIONS;
    clearExecutableCache();
    clearQuotaCache();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearExecutableCache();
    clearQuotaCache();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('partial then complete runs twice, returns complete, strips status line, and keeps separate logs', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.AGY_CLI_PATH = makeScriptedAgy(tmpDir, [
      { stdout: 'Implemented step 1.\nRemaining:\n- Step 2\nDELEGATION_STATUS: partial\n' },
      { stdout: 'Implemented step 2. All done.\n**`DELEGATION_STATUS: complete`**\n' },
    ], stateFile, promptsFile);

    const res: any = await delegateTask({
      prompt: 'Build feature A and B',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'agy',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
      runId: '11223344',
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 2);
    assert.equal(res.attempts.length, 2);
    assert.doesNotMatch(res.stdout, /DELEGATION_STATUS/i);
    assert.match(res.stdout, /Implemented step 2/);

    const prompts = readPrompts(promptsFile);
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /DELEGATION_STATUS: complete/);
    assert.match(prompts[1], /Build feature A and B/);
    assert.match(prompts[1], /Implemented step 1/);
    assert.match(prompts[1], /git status/i);
    assert.match(prompts[1], /git diff/i);

    const logFiles = fs.readdirSync(path.join(tmpDir, 'logs')).filter(f => f.endsWith('.log')).sort();
    assert.equal(logFiles.length, 2, `expected 2 separate run logs, got: ${logFiles.join(', ')}`);
    const contents = logFiles.map(f => fs.readFileSync(path.join(tmpDir, 'logs', f), 'utf8'));
    assert.ok(contents.some(c => c.includes('Implemented step 1')));
    assert.ok(contents.some(c => c.includes('Implemented step 2')));
  });

  it('partial four times stops at the default cap (3 continuations) with status incomplete', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Did 1.\nRemaining:\n- 2\n- 3\n- 4\nDELEGATION_STATUS: partial\n' },
      { stdout: 'Did 2.\nRemaining:\n- 3\n- 4\nDELEGATION_STATUS: partial\n' },
      { stdout: 'Did 3.\nRemaining:\n- 4\nDELEGATION_STATUS: partial\n' },
      { stdout: 'Did 4 part A.\nRemaining:\n- 4 part B\nDELEGATION_STATUS: partial\n' },
      { stdout: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
    ], stateFile, promptsFile);

    const registry = new JobRegistry(50, 3600000, new JobStore(path.join(tmpDir, 'jobs')));
    const job = registry.start('delegate_task', async (signal, onAgent) => {
      const r: any = await delegateTask({
        prompt: 'Big task',
        taskType: 'implementation',
        sandbox: 'workspace-write',
        agent: 'codex',
        fallbackAgent: 'none',
        balanceQuota: false,
        workDir: tmpDir,
        signal,
        onProgress: onAgent,
      });
      return {
        exitCode: r.exitCode,
        result: r.stdout,
        usedAgents: [r.usedAgent],
        attempts: r.attempts,
        logPath: r.logPath,
        completion: r.completion,
        rounds: r.rounds,
      } as any;
    });

    const finished: any = await registry.wait(job.job_id, 10);
    assert.equal(finished.exitCode, 0);
    assert.equal(finished.status, 'incomplete');
    assert.equal(finished.completion, 'partial');
    assert.equal(finished.rounds, 4);
    assert.equal(finished.attempts.length, 4);
    assert.equal(readPrompts(promptsFile).length, 4);
  });

  it('stops early when a continuation round makes no progress on remaining items', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Tried step 1.\nRemaining:\n- Finish parser\n- Add tests\nDELEGATION_STATUS: partial\n' },
      { stdout: 'Retried step 1.\nRemaining:\n- Finish parser\n- Add tests\nDELEGATION_STATUS: partial\n' },
      { stdout: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
    ], stateFile, promptsFile);

    const res: any = await delegateTask({
      prompt: 'Parser task',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.completion, 'partial');
    assert.equal(res.rounds, 2);
    assert.equal(readPrompts(promptsFile).length, 2);
  });

  it('blocked and unknown do not re-run', async () => {
    for (const [label, stdout, expected] of [
      ['blocked', 'Missing API key.\nRemaining:\n- Call endpoint\n`DELEGATION_STATUS: blocked`\n', 'blocked'],
      ['unknown', 'Done reviewing, looks fine without marker.', 'unknown'],
      ['prose-only', 'Earlier we mentioned DELEGATION_STATUS: partial as an example.', 'unknown'],
    ] as const) {
      const subDir = path.join(tmpDir, label);
      fs.mkdirSync(subDir, { recursive: true });
      const stateFile = path.join(subDir, 'state.json');
      const promptsFile = path.join(subDir, 'prompts.json');
      process.env.CODEX_CLI_PATH = makeScriptedCodex(subDir, [
        { stdout },
        { stdout: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
      ], stateFile, promptsFile);
      clearExecutableCache();

      const res: any = await delegateTask({
        prompt: `Task ${label}`,
        taskType: 'implementation',
        sandbox: 'workspace-write',
        agent: 'codex',
        codexEphemeral: true,
        fallbackAgent: 'none',
        balanceQuota: false,
        workDir: subDir,
      });

      assert.equal(res.exitCode, 0, label);
      assert.equal(res.completion, expected, label);
      assert.equal(res.rounds, 1, label);
      assert.equal(readPrompts(promptsFile).length, 1, label);
      if (expected === 'blocked') {
        assert.doesNotMatch(res.stdout, /DELEGATION_STATUS/i);
      } else {
        assert.equal(res.stdout.trim(), stdout.trim());
      }
    }
  });

  it('read-only, analysis, and review prompts are unchanged and invoke_* stays raw', async () => {
    const cases = [
      { name: 'read-only-impl', sandbox: 'read-only' as const, taskType: 'implementation' as const },
      { name: 'write-analysis', sandbox: 'workspace-write' as const, taskType: 'analysis' as const },
      { name: 'write-review', sandbox: 'workspace-write' as const, taskType: 'review' as const },
    ];
    for (const c of cases) {
      const subDir = path.join(tmpDir, c.name);
      fs.mkdirSync(subDir, { recursive: true });
      const stateFile = path.join(subDir, 'state.json');
      const promptsFile = path.join(subDir, 'prompts.json');
      process.env.CODEX_CLI_PATH = makeScriptedCodex(subDir, [
        { stdout: 'Partial report\nDELEGATION_STATUS: partial\n' },
      ], stateFile, promptsFile);
      clearExecutableCache();

      const res: any = await delegateTask({
        prompt: `EXACT_PROMPT_${c.name}`,
        sandbox: c.sandbox,
        taskType: c.taskType,
        agent: 'codex',
        fallbackAgent: 'none',
        balanceQuota: false,
        workDir: subDir,
      });
      const prompts = readPrompts(promptsFile);
      assert.equal(prompts.length, 1, c.name);
      assert.equal(prompts[0].trim(), `EXACT_PROMPT_${c.name}`, c.name);
      assert.equal(res.rounds, 1, c.name);
      assert.equal(res.completion, 'unknown', c.name);
    }

    // invoke_codex stays raw single run with no contract
    const rawDir = path.join(tmpDir, 'raw-invoke');
    fs.mkdirSync(rawDir, { recursive: true });
    const rawState = path.join(rawDir, 'state.json');
    const rawPrompts = path.join(rawDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(rawDir, [
      { stdout: 'raw partial\nDELEGATION_STATUS: partial\n' },
    ], rawState, rawPrompts);
    clearExecutableCache();

    await handleInvokeCodex({
      async: false,
      prompt: 'RAW_INVOKE_PROMPT',
      sandbox: 'workspace-write',
      ephemeral: true,
      timeout_sec: 0,
      work_dir: rawDir,
    });
    const invokedPrompts = readPrompts(rawPrompts);
    assert.equal(invokedPrompts.length, 1);
    assert.equal(invokedPrompts[0].trim(), 'RAW_INVOKE_PROMPT');
  });

  it('max_continuations=0 (option and env) disables auto-continue while keeping contract and status', async () => {
    const stateFile = path.join(tmpDir, 'state-mc0.json');
    const promptsFile = path.join(tmpDir, 'prompts-mc0.json');
    process.env.AGY_CLI_PATH = makeScriptedAgy(tmpDir, [
      { stdout: 'Did half.\nRemaining:\n- Other half\nDELEGATION_STATUS: partial\n' },
      { stdout: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
    ], stateFile, promptsFile);

    const res: any = await delegateTask({
      prompt: 'Two halves',
      taskType: 'scaffolding',
      sandbox: 'workspace-write',
      agent: 'agy',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
      maxContinuations: 0,
    } as any);

    assert.equal(res.exitCode, 0);
    assert.equal(res.completion, 'partial');
    assert.equal(res.rounds, 1);
    assert.equal(readPrompts(promptsFile).length, 1);
    assert.match(readPrompts(promptsFile)[0], /DELEGATION_STATUS: complete/);

    // Via env default
    const stateFile2 = path.join(tmpDir, 'state-env0.json');
    const promptsFile2 = path.join(tmpDir, 'prompts-env0.json');
    process.env.AGENT_DELEGATION_MAX_CONTINUATIONS = '0';
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Did half.\nRemaining:\n- Other half\nDELEGATION_STATUS: partial\n' },
    ], stateFile2, promptsFile2);
    clearExecutableCache();

    const res2: any = await delegateTask({
      prompt: 'Two halves env',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });
    assert.equal(res2.completion, 'partial');
    assert.equal(res2.rounds, 1);
    assert.equal(readPrompts(promptsFile2).length, 1);

    assert.ok('max_continuations' in delegateTaskSchema.shape);
    assert.ok('max_continuations' in delegateParallelSchema.shape);
  });

  it('cancellation between rounds stops before starting the next round', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Part 1 done.\nRemaining:\n- Part 2\nDELEGATION_STATUS: partial\n' },
      { stdout: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
    ], stateFile, promptsFile);

    const controller = new AbortController();
    const res: any = await delegateTask({
      prompt: 'Cancel test',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
      signal: controller.signal,
      onRound: (round: number) => {
        if (round === 1) setImmediate(() => controller.abort());
      },
    } as any);

    assert.equal(res.exitCode, EXIT_CODES.CANCELLED);
    assert.equal(res.cancelled, true);
    assert.equal(res.rounds, 1);
    assert.equal(readPrompts(promptsFile).length, 1);
  });

  it('total timeout budget spans across rounds instead of resetting per round', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Step 1.\nRemaining:\n- Step 2\nDELEGATION_STATUS: partial\n', delayMs: 450 },
      { stdout: 'Step 2.\nDELEGATION_STATUS: complete\n', delayMs: 900 },
    ], stateFile, promptsFile);

    const started = Date.now();
    const res: any = await delegateTask({
      prompt: 'Timed multi-round task',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
      timeoutSec: 0.9,
    });
    const elapsed = Date.now() - started;

    assert.equal(res.exitCode, EXIT_CODES.TIMEOUT);
    assert.equal(res.timedOut, true);
    assert.equal(res.completion, 'partial');
    assert.equal(res.rounds, 2);
    assert.ok(elapsed < 1700, `expected total timeout around 0.9s, took ${elapsed}ms`);
  });

  it('partial then quota failure fails over with partial-work context even under handoff threshold', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    const agyCapture = path.join(tmpDir, 'agy-capture.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Added auth.ts.\nRemaining:\n- Add middleware tests\nDELEGATION_STATUS: partial\n' },
      { stderr: "You've hit your usage limit\n", exitCode: 1 },
    ], stateFile, promptsFile);
    process.env.AGY_CLI_PATH = makeFakeAcpCli(tmpDir, {
      name: 'agy',
      output: 'Added middleware tests.\nDELEGATION_STATUS: complete\n',
      recordFile: agyCapture,
    });

    const res: any = await delegateTask({
      prompt: 'ORIGINAL_AUTH_TASK',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'agy',
      balanceQuota: false,
      workDir: tmpDir,
      handoffThresholdMs: 60000,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.usedAgent, 'agy');
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 3);
    assert.deepEqual(res.attempts.map((a: any) => [a.agent, a.exitCode]), [
      ['codex', 0],
      ['codex', EXIT_CODES.QUOTA_EXCEEDED],
      ['agy', 0],
    ]);

    const agySeen = fs.readFileSync(agyCapture, 'utf8');
    assert.match(agySeen, /ORIGINAL_AUTH_TASK/);
    assert.match(agySeen, /Added auth\.ts/);
    assert.match(agySeen, /Add middleware tests/);
    assert.match(agySeen, /git status/i);
    assert.match(agySeen, /git diff/i);
    assert.match(agySeen, /DELEGATION_STATUS: complete/);
  });

  it('incomplete survives store reload and ends polling, while running shows round', async () => {
    const storeDir = path.join(tmpDir, 'jobs');
    const store = new JobStore(storeDir);
    const owner = new JobRegistry(50, 3600000, store);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });

    const job = owner.start('delegate_task', async (_signal, onAgent, parallel: any) => {
      parallel.onRound?.(2, 'codex');
      onAgent('codex', 'working on round 2');
      await gate;
      return {
        exitCode: 0,
        result: 'still partial',
        usedAgents: ['codex'],
        completion: 'partial',
        rounds: 4,
      } as any;
    });

    await delay(15);
    const runningStatus: any = presentJobStatus(owner.get(job.job_id)!);
    assert.equal(runningStatus.status, 'running');
    assert.equal(runningStatus.round, 2);

    release();
    const waited: any = await owner.wait(job.job_id, 2);
    assert.equal(waited.status, 'incomplete');
    assert.equal(waited.exitCode, 0);
    assert.equal(waited.completion, 'partial');
    assert.equal(waited.rounds, 4);

    // Reload from disk via a fresh JobRegistry
    const reloadedRegistry = new JobRegistry(50, 3600000, new JobStore(storeDir));
    const pollRes = await handleGetJobResult({ job_id: job.job_id, wait_sec: 1 }, reloadedRegistry);
    const pollJson = JSON.parse(pollRes.content[0].text);
    assert.equal(pollJson.status, 'incomplete');
    assert.equal(pollJson.exitCode, 0);
    assert.equal(pollJson.completion, 'partial');
    assert.equal(pollJson.rounds, 4);

    const statusJson = JSON.parse(handleGetJobStatus({ job_id: job.job_id }, reloadedRegistry).content[0].text);
    assert.equal(statusJson.status, 'incomplete');
    assert.equal(statusJson.completion, 'partial');
    assert.equal(statusJson.rounds, 4);

    // Foreign-owner polling ends on incomplete as well.
    const foreignId = 'beefdead1234';
    store.write({
      job_id: foreignId,
      kind: 'delegate_task',
      status: 'incomplete',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      usedAgents: ['codex'],
      exitCode: 0,
      result: 'blocked item',
      completion: 'blocked',
      rounds: 1,
      ownerPid: process.ppid,
    } as any);
    const foreignWaited: any = await reloadedRegistry.wait(foreignId, 2);
    assert.equal(foreignWaited.status, 'incomplete');
    assert.equal(foreignWaited.completion, 'blocked');
    assert.equal(foreignWaited.rounds, 1);
  });

  it('delegate_parallel surfaces per-task completion and rounds and marks batch incomplete', async () => {
    const stateFile = path.join(tmpDir, 'state.json');
    const promptsFile = path.join(tmpDir, 'prompts.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Task 0 done.\nDELEGATION_STATUS: complete\n' },
      { stdout: 'Task 1 blocked.\nRemaining:\n- Need schema\nDELEGATION_STATUS: blocked\n' },
    ], stateFile, promptsFile);

    const results: any[] = await delegateParallel({
      tasks: ['T0', 'T1'],
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      maxConcurrency: 1,
      workDir: tmpDir,
    });

    assert.equal(results[0].completion, 'complete');
    assert.equal(results[0].rounds, 1);
    assert.equal(results[1].completion, 'blocked');
    assert.equal(results[1].rounds, 1);
    assert.doesNotMatch(results[0].output, /DELEGATION_STATUS/i);
    assert.doesNotMatch(results[1].output, /DELEGATION_STATUS/i);

    const syncJson = JSON.parse(presentSyncParallel(results));
    assert.equal(syncJson.tasks[0].completion, 'complete');
    assert.equal(syncJson.tasks[0].rounds, 1);
    assert.equal(syncJson.tasks[1].completion, 'blocked');
    assert.equal(syncJson.tasks[1].rounds, 1);

    // Also test async dispatch via handleDelegateParallel end-to-end
    const asyncState = path.join(tmpDir, 'state-async.json');
    const asyncPrompts = path.join(tmpDir, 'prompts-async.json');
    process.env.CODEX_CLI_PATH = makeScriptedCodex(tmpDir, [
      { stdout: 'Async T0 done.\nDELEGATION_STATUS: complete\n' },
      { stdout: 'Async T1 blocked.\nRemaining:\n- Need schema\nDELEGATION_STATUS: blocked\n' },
    ], asyncState, asyncPrompts);
    clearExecutableCache();
    const dispatched = await handleDelegateParallel({
      async: true,
      tasks: ['T0', 'T1'],
      task_type: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallback_agent: 'none',
      balance_quota: false,
      max_concurrency: 1,
      work_dir: tmpDir,
      timeout_sec: 0,
      codex_ephemeral: true,
    });
    const jobId = JSON.parse(dispatched.content[0].text).job_id;
    const polled = JSON.parse((await handleGetJobResult({ job_id: jobId, wait_sec: 10 })).content[0].text);
    assert.equal(polled.status, 'incomplete');
    assert.equal(polled.exitCode, 0);
    assert.equal(polled.completion, 'blocked');
    assert.equal(polled.tasks[0].completion, 'complete');
    assert.equal(polled.tasks[0].rounds, 1);
    assert.equal(polled.tasks[1].completion, 'blocked');
    assert.equal(polled.tasks[1].rounds, 1);

    const store = new JobStore(path.join(tmpDir, 'jobs'));
    const jobRes = presentJobResult({
      job_id: '0123456789ab',
      kind: 'delegate_parallel',
      status: 'incomplete',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      usedAgents: ['codex'],
      exitCode: 0,
      tasks: results,
    } as any);
    assert.equal(jobRes.payload.status, 'incomplete');
    assert.equal((jobRes.payload.tasks as any[])[1].completion, 'blocked');
    assert.equal((jobRes.payload.tasks as any[])[1].rounds, 1);
    store.write({
      job_id: '0123456789ab',
      kind: 'delegate_parallel',
      status: 'incomplete',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      usedAgents: ['codex'],
      exitCode: 0,
      tasks: results,
    } as any);
    assert.equal(store.read('0123456789ab')?.status, 'incomplete');
    void handleDelegateTask;
  });

  it('pruneRunLogs cleans up round log files (-rN) once expired', () => {
    const dir = path.join(tmpDir, 'prune-logs');
    fs.mkdirSync(dir, { recursive: true });
    const oldTime = new Date(Date.now() - RUN_LOG_RETENTION_MS - 60000);
    for (const name of ['11223344-codex.log', '11223344-r2-codex.log', '11223344-task-0-r3-agy.log']) {
      const f = path.join(dir, name);
      fs.writeFileSync(f, 'x');
      fs.utimesSync(f, oldTime, oldTime);
    }
    assert.equal(pruneRunLogs(dir), 3);
  });
});
