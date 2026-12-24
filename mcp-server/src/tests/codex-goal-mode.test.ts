import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EXIT_CODES } from '../core/types.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import {
  buildCodexMissingStatusResumePrompt,
  buildCodexResumePrompt,
  buildInitialPrompt,
  delegateTask,
} from '../services/dispatcher/delegate-service.js';
import { delegateTaskSchema, delegateParallelSchema } from '../tools/delegate.js';
import { invokeCodexSchema } from '../tools/invokers.js';
import { makeFakeAcpCli } from './helpers/fake-acp.js';

interface RecordedCall {
  argv: string[];
  cwd: string;
  outFile?: string;
  junctionExisted: boolean;
}

interface CodexStep {
  output?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  sessionId?: string;
  delayMs?: number;
}

/**
 * Fake Codex CLI using a .cjs script invoked via a tiny shim that passes
 * arguments directly. On Windows, we generate a real .cmd wrapper, and to
 * avoid cmd.exe newline truncation in multi-line prompts we also support
 * recording argv through a JSON log file and letting the test inspect the
 * single-line or first-line / prompt args as received.
 * Wait: Node spawnProcess runs .cmd via cmd.exe, which truncates at newlines
 * when passing multiline arguments. For assertions that need full multi-line
 * prompt text on Windows, we use a small native-spawn trick: invoke node
 * indirectly? No, CODEX_CLI_PATH must be a file resolvable by resolveCodexExecutable.
 * Since spawnProcess spawns .cmd through cmd.exe, let's check: wait — in
 * core/process.ts, does it pass args verbatim or escape newlines? Let's write
 * the fake CLI cleanly and test directly.
 */
function makeRecordingCodex(dir: string, steps: CodexStep[], callsFile: string, stateFile: string, checkPath?: string): string {
  const script = path.join(dir, 'codex-rec.cjs');
  const cfg = JSON.stringify({ steps, callsFile, stateFile, checkPath });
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

const argv = process.argv.slice(2);
let outFile;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-o' || argv[i] === '--output-last-message') outFile = argv[i + 1];
}
const prev = fs.existsSync(cfg.callsFile) ? JSON.parse(fs.readFileSync(cfg.callsFile, 'utf8')) : [];
prev.push({
  argv,
  cwd: process.cwd(),
  outFile,
  junctionExisted: cfg.checkPath ? fs.existsSync(cfg.checkPath) : true,
});
fs.writeFileSync(cfg.callsFile, JSON.stringify(prev), 'utf8');

const finish = () => {
  if (step.sessionId) {
    process.stderr.write('OpenAI Codex v0.167.0-alpha\\n--------\\nsession id: ' + step.sessionId + '\\n--------\\n');
  }
  if (step.stderr) process.stderr.write(step.stderr);
  if (step.output !== undefined && outFile) {
    fs.writeFileSync(outFile, step.output, 'utf8');
  }
  if (step.stdout) process.stdout.write(step.stdout);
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

function readCalls(callsFile: string): RecordedCall[] {
  if (!fs.existsSync(callsFile)) return [];
  return JSON.parse(fs.readFileSync(callsFile, 'utf8'));
}

const ALLOWED_RESUME_FLAGS = new Set([
  '-c',
  '--last',
  '--all',
  '--enable',
  '--disable',
  '-i',
  '--strict-config',
  '-m',
  '--skip-git-repo-check',
  '--ephemeral',
  '--output-schema',
  '--json',
  '-o',
]);

describe('Codex goal mode and resume continuation', () => {
  let tmpDir: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-goal-test-'));
    savedEnv = {
      CODEX_CLI_PATH: process.env.CODEX_CLI_PATH,
      AGY_CLI_PATH: process.env.AGY_CLI_PATH,
      AGENT_DELEGATION_DEPTH: process.env.AGENT_DELEGATION_DEPTH,
      AGENT_DELEGATION_LOG_DIR: process.env.AGENT_DELEGATION_LOG_DIR,
      AGENT_DELEGATION_MAX_CONTINUATIONS: process.env.AGENT_DELEGATION_MAX_CONTINUATIONS,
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

  it('goal prompt and resume prompts include required instructions without duplicated contract text', () => {
    const initial = buildInitialPrompt('Implement A and B with tests', true, true);
    assert.ok(initial.startsWith('Goal mode:'));
    assert.match(initial, /create_goal/);
    assert.match(initial, /acceptance item/i);
    assert.match(initial, /update_goal/);
    assert.match(initial, /only after verification/i);
    assert.match(initial, /unavailable, carry on without them/i);
    assert.equal((initial.match(/DELEGATION_STATUS: complete/g) || []).length, 1);
    assert.equal((initial.match(/create_goal/g) || []).length, 1);

    const nonGoal = buildInitialPrompt('Implement A and B', false, true);
    assert.doesNotMatch(nonGoal, /create_goal/);
    assert.equal((nonGoal.match(/DELEGATION_STATUS: complete/g) || []).length, 1);

    const resume = buildCodexResumePrompt();
    assert.match(resume, /goal/i);
    assert.match(resume, /git status/i);
    assert.match(resume, /update_goal/);
    assert.equal((resume.match(/DELEGATION_STATUS: complete/g) || []).length, 1);

    const missing = buildCodexMissingStatusResumePrompt();
    assert.match(missing, /goal/i);
    assert.match(missing, /update_goal/);
    assert.equal((missing.match(/DELEGATION_STATUS: complete/g) || []).length, 1);
  });

  it('schemas treat codex_ephemeral as tri-state (unset by default) while invoke_codex keeps default true', () => {
    assert.equal(delegateTaskSchema.parse({ prompt: 'p', work_dir: tmpDir }).codex_ephemeral, undefined);
    assert.equal(delegateParallelSchema.parse({ tasks: ['p'], work_dir: tmpDir }).codex_ephemeral, undefined);
    assert.equal(delegateTaskSchema.parse({ prompt: 'p', work_dir: tmpDir, codex_ephemeral: true }).codex_ephemeral, true);
    assert.equal(delegateTaskSchema.parse({ prompt: 'p', work_dir: tmpDir, codex_ephemeral: false }).codex_ephemeral, false);
    assert.equal(invokeCodexSchema.parse({ prompt: 'p', work_dir: tmpDir }).ephemeral, true);
  });

  it('write implementation on Codex defaults to persistent thread with goal mode instructions and no --ephemeral', async () => {
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      {
        sessionId: '11111111-2222-3333-4444-555555555555',
        output: 'All done.\nDELEGATION_STATUS: complete\n',
      },
    ], callsFile, stateFile);

    const res: any = await delegateTask({
      prompt: 'IMPLEMENT_X',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 1);

    const calls = readCalls(callsFile);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].argv[0], 'exec');
    assert.ok(!calls[0].argv.includes('--ephemeral'), `expected no --ephemeral, got: ${calls[0].argv.join(' ')}`);
    // First line of prompt starts with goal mode header (safe even on Windows .cmd)
    const promptArg = calls[0].argv.at(-1) || '';
    assert.match(promptArg, /goal/i);
  });

  it('review, analysis, read-only, and explicit codex_ephemeral=true keep --ephemeral and no goal text', async () => {
    const cases = [
      { name: 'review', taskType: 'review' as const, sandbox: 'workspace-write' as const, codexEphemeral: undefined },
      { name: 'analysis', taskType: 'analysis' as const, sandbox: 'workspace-write' as const, codexEphemeral: undefined },
      { name: 'read-only', taskType: 'implementation' as const, sandbox: 'read-only' as const, codexEphemeral: undefined },
      { name: 'explicit-true', taskType: 'implementation' as const, sandbox: 'workspace-write' as const, codexEphemeral: true },
    ];

    for (const c of cases) {
      const subDir = path.join(tmpDir, c.name);
      fs.mkdirSync(subDir, { recursive: true });
      const callsFile = path.join(subDir, 'calls.json');
      const stateFile = path.join(subDir, 'state.json');
      process.env.CODEX_CLI_PATH = makeRecordingCodex(subDir, [
        { output: 'Done.\nDELEGATION_STATUS: complete\n' },
      ], callsFile, stateFile);
      clearExecutableCache();

      await delegateTask({
        prompt: `PLAIN_${c.name}`,
        taskType: c.taskType,
        sandbox: c.sandbox,
        codexEphemeral: c.codexEphemeral,
        agent: 'codex',
        fallbackAgent: 'none',
        balanceQuota: false,
        workDir: subDir,
      });

      const calls = readCalls(callsFile);
      assert.equal(calls.length, 1, c.name);
      assert.ok(calls[0].argv.includes('--ephemeral'), `${c.name}: expected --ephemeral in ${calls[0].argv.join(' ')}`);
      const promptArg = calls[0].argv.at(-1) || '';
      assert.ok(promptArg.startsWith(`PLAIN_${c.name}`), `${c.name}: expected prompt to start with original prompt, got: ${promptArg}`);
    }
  });

  it('partial resumes the parsed session id with only allowed options and the same cwd', async () => {
    const sid = '11111111-2222-3333-4444-555555555555';
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      {
        sessionId: sid,
        output: 'Step 1 done.\nRemaining:\n- Step 2\nDELEGATION_STATUS: partial\n',
      },
      {
        sessionId: sid,
        output: 'Step 2 done.\nDELEGATION_STATUS: complete\n',
      },
    ], callsFile, stateFile);

    const res: any = await delegateTask({
      prompt: 'MULTI_STEP_GOAL',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
      codexModel: 'gpt-6.1-terra',
      codexEffort: 'medium',
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 2);
    assert.equal(res.sessionId, sid);

    const calls = readCalls(callsFile);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].argv[0], 'exec');
    assert.notEqual(calls[0].argv[1], 'resume');

    const r = calls[1];
    assert.equal(r.argv[0], 'exec');
    assert.equal(r.argv[1], 'resume');
    assert.equal(r.argv[2], sid);
    assert.equal(r.cwd, calls[0].cwd);

    // Verify no disallowed flags and required flags are present
    for (const forbidden of ['--cd', '--sandbox', '--approve-for-me', '--add-dir', '--color', '--ephemeral']) {
      assert.ok(!r.argv.includes(forbidden), `resume must not include ${forbidden}: ${r.argv.join(' ')}`);
    }
    assert.ok(r.argv.includes('--skip-git-repo-check'), `resume missing --skip-git-repo-check`);
    assert.ok(r.argv.includes('-m'), `resume missing -m`);
    assert.ok(r.argv.includes('-o'), `resume missing -o`);
    assert.ok(r.argv.some((a, i) => r.argv[i - 1] === '-c' && a === 'sandbox_mode="workspace-write"'), `resume missing -c sandbox_mode="workspace-write": ${r.argv.join(' ')}`);
    assert.ok(r.argv.some((a, i) => r.argv[i - 1] === '-c' && a === 'model_reasoning_effort="medium"'), `resume missing -c model_reasoning_effort="medium": ${r.argv.join(' ')}`);

    for (let i = 3; i < r.argv.length - 1; i++) {
      const tok = r.argv[i];
      if (tok.startsWith('-')) {
        assert.ok(ALLOWED_RESUME_FLAGS.has(tok), `disallowed resume option: ${tok}`);
      }
    }
  });

  it('missing status line on Codex goal run triggers exactly one resume', async () => {
    const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      { sessionId: sid, output: 'Finished coding without status marker.' },
      { sessionId: sid, output: 'Still forgot the status marker.' },
      { sessionId: sid, output: 'SHOULD NOT RUN\nDELEGATION_STATUS: complete\n' },
    ], callsFile, stateFile);

    const res: any = await delegateTask({
      prompt: 'MISSING_STATUS_TASK',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'unknown');
    assert.equal(res.rounds, 2);
    const calls = readCalls(callsFile);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].argv[0], 'exec');
    assert.equal(calls[1].argv[1], 'resume');
    assert.equal(calls[1].argv[2], sid);
  });

  it('resume failure before doing work falls back to a fresh-run hand-off prompt', async () => {
    const sid = '22222222-3333-4444-5555-666666666666';
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      { sessionId: sid, output: 'Part 1 done.\nRemaining:\n- Part 2\nDELEGATION_STATUS: partial\n' },
      { stderr: 'Error: session not found for id ' + sid + '\n', exitCode: 1 },
      { sessionId: '33333333-4444-5555-6666-777777777777', output: 'Part 2 done.\nDELEGATION_STATUS: complete\n' },
    ], callsFile, stateFile);

    const res: any = await delegateTask({
      prompt: 'FALLBACK_TASK',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 3);
    const calls = readCalls(callsFile);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].argv[1] !== 'resume', true);
    assert.equal(calls[1].argv[1], 'resume');
    assert.equal(calls[1].argv[2], sid);
    assert.equal(calls[2].argv[0], 'exec');
    assert.notEqual(calls[2].argv[1], 'resume');
  });

  it('missing session id falls back to fresh-run continuation prompt', async () => {
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      { output: 'Part 1 done.\nRemaining:\n- Part 2\nDELEGATION_STATUS: partial\n' },
      { output: 'Part 2 done.\nDELEGATION_STATUS: complete\n' },
    ], callsFile, stateFile);

    const res: any = await delegateTask({
      prompt: 'NO_SESSION_ID_TASK',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: tmpDir,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.completion, 'complete');
    assert.equal(res.rounds, 2);
    const calls = readCalls(callsFile);
    assert.equal(calls.length, 2);
    assert.notEqual(calls[1].argv[1], 'resume');
  });

  it('quota failure during resume fails over to another agent with partial-work context', async () => {
    const sid = '44444444-5555-6666-7777-888888888888';
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');
    const agyCapture = path.join(tmpDir, 'agy-capture.json');
    process.env.CODEX_CLI_PATH = makeRecordingCodex(tmpDir, [
      { sessionId: sid, output: 'Added parser.ts.\nRemaining:\n- Add parser tests\nDELEGATION_STATUS: partial\n' },
      { stderr: "You've hit your usage limit\n", exitCode: 1 },
    ], callsFile, stateFile);
    process.env.AGY_CLI_PATH = makeFakeAcpCli(tmpDir, {
      name: 'agy',
      output: 'Added parser tests.\nDELEGATION_STATUS: complete\n',
      recordFile: agyCapture,
    });

    const res: any = await delegateTask({
      prompt: 'QUOTA_RESUME_TASK',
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
    const calls = readCalls(callsFile);
    assert.equal(calls[1].argv[1], 'resume');
    const agySeen = fs.readFileSync(agyCapture, 'utf8');
    assert.match(agySeen, /QUOTA_RESUME_TASK/);
    assert.match(agySeen, /Added parser\.ts/);
    assert.match(agySeen, /Add parser tests/);
    assert.match(agySeen, /git status/i);
    assert.doesNotMatch(agySeen, /create_goal/i);
  });

  it('keeps the ASCII junction alive across all rounds and cleans it up at the end on Windows non-ASCII paths', async () => {
    if (process.platform !== 'win32') return;
    const nonAsciiDir = path.join(tmpDir, '測試專案');
    fs.mkdirSync(nonAsciiDir, { recursive: true });
    const sid = '55555555-6666-7777-8888-999999999999';
    const callsFile = path.join(tmpDir, 'calls.json');
    const stateFile = path.join(tmpDir, 'state.json');

    // Compute expected junction path by spying with ensureAsciiDirectory once then removing it?
    // Even better: record process.cwd() on round 1 and verify on round 2 it is the exact same
    // path AND verify inode/existence via a small helper checking the path wasn't recreated!
    const script = path.join(tmpDir, 'codex-junction.cjs');
    fs.writeFileSync(
      script,
      `
const fs = require('node:fs');
const callsFile = ${JSON.stringify(callsFile)};
const stateFile = ${JSON.stringify(stateFile)};
const sid = ${JSON.stringify(sid)};
let idx = 0;
if (fs.existsSync(stateFile)) idx = JSON.parse(fs.readFileSync(stateFile, 'utf8')).count || 0;
fs.writeFileSync(stateFile, JSON.stringify({ count: idx + 1 }), 'utf8');
const argv = process.argv.slice(2);
let outFile;
for (let i = 0; i < argv.length; i++) if (argv[i] === '-o' || argv[i] === '--output-last-message') outFile = argv[i + 1];
const cwd = process.cwd();
const stat = fs.lstatSync(cwd);
const prev = fs.existsSync(callsFile) ? JSON.parse(fs.readFileSync(callsFile, 'utf8')) : [];
prev.push({ argv, cwd, birthtimeMs: stat.birthtimeMs, ino: String(stat.ino), outFile });
fs.writeFileSync(callsFile, JSON.stringify(prev), 'utf8');
process.stderr.write('session id: ' + sid + '\\n');
if (outFile) {
  fs.writeFileSync(outFile, idx === 0 ? 'Part 1.\\nRemaining:\\n- Part 2\\nDELEGATION_STATUS: partial\\n' : 'Done.\\nDELEGATION_STATUS: complete\\n', 'utf8');
}
process.exit(0);
`,
      'utf8'
    );
    const bin = path.join(tmpDir, 'codex.cmd');
    fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %ERRORLEVEL%\r\n`, 'utf8');
    process.env.CODEX_CLI_PATH = bin;

    const res: any = await delegateTask({
      prompt: 'JUNCTION_PERSIST_TASK',
      taskType: 'implementation',
      sandbox: 'workspace-write',
      agent: 'codex',
      fallbackAgent: 'none',
      balanceQuota: false,
      workDir: nonAsciiDir,
    });

    assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
    assert.equal(res.rounds, 2);
    const calls = JSON.parse(fs.readFileSync(callsFile, 'utf8'));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cwd, calls[1].cwd);
    assert.notEqual(path.resolve(calls[0].cwd), path.resolve(nonAsciiDir));
    // Same birthtimeMs & ino proves the junction was NOT removed and recreated between rounds.
    assert.equal(calls[1].birthtimeMs, calls[0].birthtimeMs);
    assert.equal(calls[1].ino, calls[0].ino);
    // And after delegateTask finishes, the junction is cleaned up.
    assert.equal(fs.existsSync(calls[0].cwd), false, `expected junction ${calls[0].cwd} to be removed after delegateTask`);
  });
});
