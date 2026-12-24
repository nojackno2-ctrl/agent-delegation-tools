import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EXIT_CODES } from '../core/types.js';
import { JobRegistry } from '../services/jobs/job-registry.js';
import { handleCancelJob, handleGetJobResult, handleGetJobStatus, getJobResultSchema } from '../tools/jobs.js';
import { delegateParallelSchema, delegateTaskSchema } from '../tools/delegate.js';
import {
  MAX_RESPONSE_CHARS,
  formatAttempts,
  presentCancelBrief,
  presentJobResult,
  presentSyncParallel,
} from '../tools/job-presenter.js';
import { sliceTailSafe } from '../core/text.js';
import type { ParallelTaskResult } from '../services/dispatcher/parallel-service.js';

describe('Job presenter (Section 1 & 6)', () => {
  it('sliceTailSafe never cuts a UTF-16 surrogate pair in half', () => {
    const emoji = '😀'; // length 2 in UTF-16
    const text = 'abc' + emoji;
    const sliced = sliceTailSafe(text, 1);
    assert.equal(sliced, '');
    const sliced2 = sliceTailSafe(text, 2);
    assert.equal(sliced2, emoji);
  });

  it('formatAttempts omits last failed attempt output and caps earlier ones to 400 chars', () => {
    const longFirst = 'FIRST_' + 'a'.repeat(600) + '_END1';
    const lastFailure = 'LAST_FAILURE_SHOULD_NOT_REPEAT';
    const formatted = formatAttempts([
      { agent: 'codex', exitCode: 10, durationMs: 5000, outputTail: longFirst },
      { agent: 'agy', exitCode: 1, durationMs: 2000, outputTail: lastFailure },
    ]);
    assert.match(formatted, /_END1/);
    assert.doesNotMatch(formatted, /FIRST_aaaaaa/);
    assert.doesNotMatch(formatted, /LAST_FAILURE_SHOULD_NOT_REPEAT/);
  });

  it('presentJobResult enforces MAX_RESPONSE_CHARS even for heavily escaped text', () => {
    const nasty = '"\\\n'.repeat(25000);
    const tasks: ParallelTaskResult[] = [
      { index: 0, prompt: 'small', usedAgent: 'agy', exitCode: 0, output: 'ok', durationMs: 100 },
      { index: 1, prompt: 'huge escaped', usedAgent: 'codex', exitCode: 0, output: nasty, durationMs: 200 },
      { index: 2, prompt: 'huge escaped 2', usedAgent: 'agy', exitCode: 0, output: nasty, durationMs: 300 },
    ];
    const { payload } = presentJobResult({
      job_id: 'abcdef012345',
      kind: 'delegate_parallel',
      status: 'succeeded',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      usedAgents: ['agy', 'codex'],
      exitCode: 0,
      ownerPid: 99999,
      tasks,
    });
    const serialized = JSON.stringify(payload);
    assert.ok(serialized.length <= MAX_RESPONSE_CHARS, `expected <= ${MAX_RESPONSE_CHARS}, got ${serialized.length}`);
    assert.equal((payload as any).ownerPid, undefined);
    const outTasks = (payload as any).tasks;
    assert.equal(outTasks[0].output, 'ok');
    assert.equal(outTasks[0].truncated, undefined);
    assert.equal(outTasks[1].truncated, true);
    assert.match(outTasks[1].output, /task_index=1/);
  });

  it('shares the budget equally between large outputs and uses most of it', () => {
    const task = (index: number, output: string): ParallelTaskResult =>
      ({ index, prompt: `t${index}`, usedAgent: 'codex', exitCode: 0, output, durationMs: 1, logPath: `C:\\logs\\${index}.log` });
    const tasks = [task(0, '"\\\n'.repeat(20000)), task(1, 'small'), ...[2, 3, 4, 5, 6, 7, 8, 9].map(i => task(i, `${i}中文\n`.repeat(9000) + `END${i}`))];
    const base = { job_id: 'abcdef012345', kind: 'delegate_parallel', status: 'succeeded' as const, startedAt: 'x', usedAgents: ['codex'], tasks };
    const { payload } = presentJobResult(base);
    const size = JSON.stringify(payload).length;
    assert.ok(size <= MAX_RESPONSE_CHARS && size > MAX_RESPONSE_CHARS * 0.95, `size ${size}`);
    const out = (payload as any).tasks as { output: string }[];
    assert.equal(out[1].output, 'small');
    const lengths = out.filter((_, i) => i !== 1).map(t => JSON.stringify(t.output).length);
    assert.ok(Math.max(...lengths) - Math.min(...lengths) < 50, `unfair split: ${lengths}`);
    for (const i of [2, 9]) assert.ok(out[i].output.endsWith(`END${i}`));
    const single = JSON.stringify(presentJobResult(base, 0).payload);
    assert.ok(single.length <= MAX_RESPONSE_CHARS);
    assert.match(single, /full log: /);
    assert.doesNotMatch(single, /task_index=/);
  });

  it('presentJobResult shapes parallel attempts and sync output identically', () => {
    const tasks: ParallelTaskResult[] = [
      {
        index: 0,
        prompt: 'p'.repeat(100),
        usedAgent: 'agy',
        exitCode: 0,
        output: 'done',
        durationMs: 1500,
        logPath: 't0.log',
        attempts: [
          { agent: 'codex', exitCode: 10, durationMs: 1000, outputTail: 'quota hit' },
          { agent: 'agy', exitCode: 0, durationMs: 1500, outputTail: 'done' },
        ],
      },
      {
        index: 1,
        prompt: 'short',
        usedAgent: 'codex',
        exitCode: 0,
        output: 'ok',
        durationMs: 500,
        attempts: [{ agent: 'codex', exitCode: 0, durationMs: 500, outputTail: 'ok' }],
      },
    ];
    const sync = JSON.parse(presentSyncParallel(tasks));
    assert.equal(sync.tasks[0].prompt.length, 60);
    assert.equal(sync.tasks[0].attempts.length, 2);
    assert.equal(sync.tasks[0].attempts[0].outputTail, 'quota hit');
    assert.equal(sync.tasks[0].attempts[1].outputTail, undefined);
    assert.equal(sync.tasks[1].attempts, undefined);
  });

  it('presentCancelBrief strips outputs and ownerPid and summarizes parallel tasks', async () => {
    const registry = new JobRegistry();
    const job = registry.start('delegate_parallel', async () => ({
      exitCode: EXIT_CODES.CANCELLED,
      result: 'ignored',
      tasks: [{ index: 0, prompt: 'a', usedAgent: 'codex', exitCode: 0, output: 'secret', durationMs: 100, logPath: 'a.log' }],
    }));
    await registry.wait(job.job_id, 1);
    const brief = presentCancelBrief(registry.get(job.job_id)!);
    assert.equal(brief.ownerPid, undefined);
    assert.equal(brief.result, undefined);
    assert.deepEqual(brief.tasks, [{ index: 0, usedAgent: 'codex', exitCode: 0, logPath: 'a.log' }]);
    const res = await handleCancelJob({ job_id: job.job_id }, registry);
    assert.equal(JSON.parse(res.content[0].text).ownerPid, undefined);
  });

  it('supports duplicate poll throttling with injectable clock and refetch bypass', async () => {
    const registry = new JobRegistry();
    const job = registry.start('invoke_codex', async () => ({
      exitCode: 0,
      result: 'full payload output',
      usedAgents: ['codex'],
    }));
    await registry.wait(job.job_id, 1);
    let nowMs = 1000;
    const pollCache = new Map<string, number>();
    const opts = { now: () => nowMs, pollCache };

    const first = JSON.parse((await handleGetJobResult({ job_id: job.job_id, wait_sec: 0 }, registry, opts)).content[0].text);
    assert.equal(first.result, 'full payload output');

    nowMs = 11000;
    const dup = JSON.parse((await handleGetJobResult({ job_id: job.job_id, wait_sec: 0 }, registry, opts)).content[0].text);
    assert.equal(dup.result, undefined);
    assert.match(dup.note, /Full result was already returned 10 s ago; pass refetch=true to get it again\./);

    const refetched = JSON.parse((await handleGetJobResult({ job_id: job.job_id, wait_sec: 0, refetch: true }, registry, opts)).content[0].text);
    assert.equal(refetched.result, 'full payload output');

    nowMs = 45000;
    const afterWindow = JSON.parse((await handleGetJobResult({ job_id: job.job_id, wait_sec: 0 }, registry, opts)).content[0].text);
    assert.equal(afterWindow.result, 'full payload output');

    assert.equal(getJobResultSchema.shape.refetch.parse(undefined), false);
    assert.ok(getJobResultSchema.shape.task_index);
    assert.equal(JSON.parse(handleGetJobStatus({ job_id: job.job_id }, registry).content[0].text).ownerPid, undefined);
  });

  it('places codex_ephemeral after codex_effort with the required description', () => {
    for (const schema of [delegateTaskSchema, delegateParallelSchema]) {
      const keys = Object.keys(schema.shape);
      const effortIdx = keys.indexOf('codex_effort');
      const ephIdx = keys.indexOf('codex_ephemeral');
      assert.ok(effortIdx >= 0 && ephIdx === effortIdx + 1, `expected codex_ephemeral right after codex_effort`);
      assert.equal(
        schema.shape.codex_ephemeral.description,
        'Optional override for Codex thread persistence. Unset (default): persistent goal mode for write-capable implementation/scaffolding runs, ephemeral otherwise. Set true for ephemeral thread with no goal instructions. Set false for persistent thread.'
      );
    }
  });
});
