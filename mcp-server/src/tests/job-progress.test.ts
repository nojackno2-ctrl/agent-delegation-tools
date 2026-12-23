import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EXIT_CODES } from '../core/types.js';
import { JobRegistry, JobOutcome } from '../services/jobs/job-registry.js';
import { JobStore } from '../services/jobs/job-store.js';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { clearExecutableCache } from '../core/executables.js';
import { clearQuotaCache } from '../services/quota/quota-service.js';
import { makeFakeAcpCli } from './helpers/fake-acp.js';
import { presentJobResult, presentJobStatus } from '../tools/job-presenter.js';
import { extractLastLine } from '../core/text.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('Job progress, persistence, and handoff (Sections 2, 3, 9)', () => {
  it('extractLastLine strips ANSI/control chars and blank lines', () => {
    assert.equal(extractLastLine('\x1b[32mhello\x1b[0m\n\n  world  \n'), 'world');
    assert.equal(extractLastLine(' \r\n\t\n'), undefined);
  });

  it('joins streamed fragments into one lastLine', async () => {
    const registry = new JobRegistry();
    const gate = deferred<JobOutcome>();
    const job = registry.start('invoke_agy', async (_signal, onAgent) => {
      for (const part of ['first line\nread', 'ing the ', 'config']) onAgent('agy', part);
      return gate.promise;
    });
    await delay(10);
    const running = registry.get(job.job_id)!;
    assert.equal(running.lastLine, 'reading the config');
    assert.equal(running.idleSec, 0);
    gate.resolve({ exitCode: 0, result: 'ok' });
    await registry.wait(job.job_id, 1);
  });

  it('keeps finished tasks of a batch whose server died', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-interrupted-'));
    try {
      const store = new JobStore(dir);
      const owner = new JobRegistry(50, 3600000, store);
      const gate = deferred<JobOutcome>();
      const job = owner.start('delegate_parallel', async (_signal, _onAgent, parallel) => {
        parallel.setTotal(2);
        parallel.onTaskStart(0, 'codex');
        parallel.onTaskStart(1, 'codex');
        parallel.onTaskFinish({ index: 0, prompt: 't0', usedAgent: 'codex', exitCode: 0, output: 'kept output', durationMs: 5 });
        return gate.promise;
      });
      await delay(10);
      // The same pid without the job in memory means the owner is gone.
      const snapshot = new JobRegistry(50, 3600000, store).get(job.job_id)!;
      assert.equal(snapshot.status, 'interrupted');
      assert.match(snapshot.note!, /1 of 2 tasks had finished/);
      const { payload } = presentJobResult(snapshot);
      assert.equal((payload as any).tasks[0].output, 'kept output');
      assert.equal((payload as any).ownerPid, undefined);
      gate.resolve({ exitCode: 0, result: '' });
      await owner.wait(job.job_id, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('shutdown keeps finished tasks on disk when another task ignores the abort', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-shutdown-'));
    try {
      const store = new JobStore(dir);
      const owner = new JobRegistry(50, 3600000, store);
      const gate = deferred<JobOutcome>();
      const job = owner.start('delegate_parallel', async (_signal, _onAgent, parallel) => {
        parallel.setTotal(2);
        parallel.onTaskStart(0, 'codex');
        parallel.onTaskStart(1, 'codex');
        parallel.onTaskFinish({ index: 0, prompt: 't0', usedAgent: 'codex', exitCode: 0, output: 'kept output', durationMs: 5 });
        return gate.promise;
      });
      await delay(10);
      await owner.abortAll(20);
      const snapshot = new JobRegistry(50, 3600000, store).get(job.job_id)!;
      assert.equal(snapshot.status, 'interrupted');
      assert.equal(snapshot.tasks?.[0].output, 'kept output');
      gate.resolve({ exitCode: 0, result: '' });
      await owner.wait(job.job_id, 1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('tracks parallel running progress without mixing concurrent tasks and serves finished task_index while running', async () => {
    const registry = new JobRegistry();
    const gate = deferred<JobOutcome>();
    const job = registry.start('delegate_parallel', async (_signal, _onAgent, parallel) => {
      parallel.setTotal(3);
      parallel.onTaskStart(0, 'codex');
      parallel.onTaskStart(1, 'agy');
      parallel.onTaskProgress(0, 'codex', 'codex working line\n');
      parallel.onTaskProgress(1, 'agy', 'agy working line\n');
      parallel.onTaskFinish({
        index: 0,
        prompt: 'first task',
        usedAgent: 'codex',
        exitCode: 0,
        output: 'first result ready early',
        durationMs: 100,
      });
      return gate.promise;
    });

    await delay(10);
    const running = registry.get(job.job_id)!;
    assert.equal(running.progress, '1/3 done');
    assert.equal(running.queued, 1);
    assert.equal(running.runningTasks?.length, 1);
    assert.equal(running.runningTasks?.[0].index, 1);
    assert.equal(running.runningTasks?.[0].lastLine, 'agy working line');

    const status = presentJobStatus(running);
    assert.equal(status.progress, '1/3 done');
    assert.equal(status.queued, 1);

    // Early task_index works while running.
    const early = presentJobResult(running, 0);
    assert.equal(early.isError, undefined);
    assert.equal((early.payload as any).tasks[0].output, 'first result ready early');

    // Unfinished task_index returns a clear error.
    const pending = presentJobResult(running, 1);
    assert.equal(pending.isError, true);
    assert.match(String(pending.payload.error), /not finished yet/);

    gate.resolve({
      exitCode: 0,
      result: '',
      tasks: [
        { index: 0, prompt: 'first task', usedAgent: 'codex', exitCode: 0, output: 'first result ready early', durationMs: 100 },
        { index: 1, prompt: 'second task', usedAgent: 'agy', exitCode: 0, output: 'second done', durationMs: 200 },
        { index: 2, prompt: 'third task', usedAgent: 'codex', exitCode: 0, output: 'third done', durationMs: 300 },
      ],
    });
    const finished = await registry.wait(job.job_id, 1);
    assert.equal(finished?.idleSec, undefined);
    assert.equal(finished?.lastLine, undefined);
  });

  it('persists structured tasks across memory eviction and waits for foreign live owner to finish', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-persist-test-'));
    try {
      const store = new JobStore(dir);
      const registry = new JobRegistry(0, 0, store);
      const job = registry.start('delegate_parallel', async () => ({
        exitCode: 0,
        result: '',
        tasks: [{ index: 0, prompt: 't0', usedAgent: 'codex', exitCode: 0, output: 'persisted output', durationMs: 100 }],
      }));
      await registry.wait(job.job_id, 1);
      // Evicted from memory (maxFinished=0), still found on disk with structured tasks.
      const reloaded = registry.get(job.job_id);
      assert.equal(reloaded?.tasks?.[0].output, 'persisted output');

      // Foreign live process owning a running job: wait() finishes as soon as the file updates.
      const foreignId = 'deadbeef1234';
      store.write({
        job_id: foreignId,
        kind: 'delegate_task',
        status: 'running',
        startedAt: new Date().toISOString(),
        usedAgents: ['codex'],
        ownerPid: process.ppid,
      });
      const foreignSnap = registry.get(foreignId);
      assert.equal(foreignSnap?.status, 'running');
      assert.match(foreignSnap?.note || '', /Another server process owns this job/);

      setTimeout(() => {
        store.write({
          job_id: foreignId,
          kind: 'delegate_task',
          status: 'succeeded',
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          usedAgents: ['codex'],
          exitCode: 0,
          result: 'finished externally',
          ownerPid: process.ppid,
        });
      }, 50);

      const waited = await registry.wait(foreignId, 3);
      assert.equal(waited?.status, 'succeeded');
      assert.equal(waited?.result, 'finished externally');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('injects failover handoff note after exceeding testable threshold without waiting 20s', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-test-'));
    const oldCodex = process.env.CODEX_CLI_PATH;
    const oldAgy = process.env.AGY_CLI_PATH;
    const oldDepth = process.env.AGENT_DELEGATION_DEPTH;
    const captureFile = path.join(dir, 'agy-state.json');

    try {
      process.env.AGENT_DELEGATION_DEPTH = '0';
      const codexScript = path.join(dir, 'codex.cjs');
      fs.writeFileSync(codexScript, `process.stderr.write('quota exceeded\\n'); setTimeout(() => process.exit(10), 25);`);
      const codexBin = path.join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
      fs.writeFileSync(codexBin, process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "${codexScript}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${codexScript}" "$@"\n`, { mode: 0o755 });

      const agy = makeFakeAcpCli(dir, { name: 'agy', output: 'continued ok', recordFile: captureFile });
      process.env.CODEX_CLI_PATH = codexBin;
      process.env.AGY_CLI_PATH = agy;
      clearExecutableCache();
      clearQuotaCache();

      const res = await delegateTask({
        prompt: 'ORIGINAL_TASK',
        agent: 'codex',
        fallbackAgent: 'agy',
        balanceQuota: false,
        sandbox: 'workspace-write',
        workDir: dir,
        handoffThresholdMs: 5,
      });
      assert.equal(res.exitCode, EXIT_CODES.SUCCESS);
      assert.equal(res.usedAgent, 'agy');
      const seen = fs.readFileSync(captureFile, 'utf8');
      assert.match(seen, /The previous agent \(codex\) stopped before finishing \(usage limit\)/);
      assert.match(seen, /ORIGINAL_TASK/);
    } finally {
      if (oldCodex === undefined) delete process.env.CODEX_CLI_PATH; else process.env.CODEX_CLI_PATH = oldCodex;
      if (oldAgy === undefined) delete process.env.AGY_CLI_PATH; else process.env.AGY_CLI_PATH = oldAgy;
      if (oldDepth === undefined) delete process.env.AGENT_DELEGATION_DEPTH; else process.env.AGENT_DELEGATION_DEPTH = oldDepth;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
