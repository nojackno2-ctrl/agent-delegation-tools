import type { CompletionStatus, DelegationAttempt } from '../core/types.js';
import { sliceTailSafe } from '../core/text.js';
import type { JobSnapshot, ParallelRunningTaskSnapshot, ParallelTaskSnapshot } from '../services/jobs/job-registry.js';
import type { ParallelTaskResult } from '../services/dispatcher/parallel-service.js';

export const MAX_RESPONSE_CHARS = 32000;

export interface SlimAttempt {
  agent: string;
  exitCode: number;
  durationSec: number;
  outputTail?: string;
  round?: number;
  completion?: CompletionStatus;
}

export interface PresentedParallelTask {
  index: number;
  prompt: string;
  usedAgent: string;
  exitCode: number;
  durationSec: number;
  output: string;
  logPath?: string;
  truncated?: boolean;
  attempts?: SlimAttempt[];
  completion?: CompletionStatus;
  rounds?: number;
}

function durationSec(durationMs: number): number {
  return Math.round(durationMs / 1000);
}

function formatAttemptSlim(a: DelegationAttempt): SlimAttempt {
  const entry: SlimAttempt = {
    agent: a.agent,
    exitCode: a.exitCode,
    durationSec: durationSec(a.durationMs),
  };
  if (a.round !== undefined) entry.round = a.round;
  if (a.completion !== undefined) entry.completion = a.completion;
  return entry;
}

/** Slim attempts for single/status responses (no outputTail). */
export function slimAttempts(attempts?: DelegationAttempt[]): SlimAttempt[] | undefined {
  if (!attempts || attempts.length === 0) return undefined;
  const hasFailure = attempts.some(a => a.exitCode !== 0);
  if (attempts.length <= 1 && !hasFailure) return undefined;
  return attempts.map(formatAttemptSlim);
}

/** Slim attempts for a parallel task: only when a failure occurred; outputTail (<=400) only on non-last failed attempts. */
export function slimTaskAttempts(attempts?: DelegationAttempt[]): SlimAttempt[] | undefined {
  if (!attempts || attempts.length === 0) return undefined;
  if (!attempts.some(a => a.exitCode !== 0)) return undefined;
  return attempts.map((a, i) => {
    const entry = formatAttemptSlim(a);
    const isFollowedByAnother = i < attempts.length - 1;
    if (a.exitCode !== 0 && isFollowedByAnother && a.outputTail) {
      entry.outputTail = sliceTailSafe(a.outputTail.trim(), 400);
    }
    return entry;
  });
}

/** Human-readable failover attempt summary without repeating the last failed attempt's output. */
export function formatAttempts(attempts?: DelegationAttempt[]): string {
  if (!attempts || attempts.length === 0) return '';
  if (attempts.length === 1 && attempts[0].exitCode === 0) return '';
  const lines = attempts.map((a, i) => {
    const isLast = i === attempts.length - 1;
    const header = `  [Attempt ${i + 1}: ${a.agent}] Exit ${a.exitCode} (${durationSec(a.durationMs)}s)`;
    if (isLast && a.exitCode !== 0) {
      return header;
    }
    const tail = a.outputTail ? sliceTailSafe(a.outputTail.trim(), 400) : '';
    if (!tail) return `${header}:\n    (no output)`;
    return `${header}:\n    ${tail.replace(/\n/g, '\n    ')}`;
  });
  return '\n\nFailover Attempts:\n' + lines.join('\n');
}

function truncatedPrefix(kept: number, total: number, hint: string): string {
  return `[truncated: last ${kept} of ${total} chars; ${hint}]\n`;
}

/** Characters a string adds to serialized JSON, without its surrounding quotes. */
function serializedLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

/** Longest tail (with a notice) whose serialized form fits budget; escaping makes raw length unreliable. */
function truncateToSerialized(text: string, budget: number, hint: string): string {
  let low = 0;
  let high = Math.min(text.length, Math.max(0, budget));
  let best = '';
  while (low <= high) {
    const mid = (low + high) >> 1;
    const tail = sliceTailSafe(text, mid);
    const candidate = truncatedPrefix(tail.length, text.length, hint) + tail;
    if (serializedLength(candidate) <= budget) { best = candidate; low = mid + 1; } else high = mid - 1;
  }
  return best;
}

function formatTaskBase(task: ParallelTaskResult): PresentedParallelTask {
  const entry: PresentedParallelTask = {
    index: task.index,
    prompt: task.prompt.slice(0, 60),
    usedAgent: task.usedAgent,
    exitCode: task.exitCode,
    durationSec: durationSec(task.durationMs),
    output: task.output ?? '',
  };
  if (task.completion !== undefined) entry.completion = task.completion;
  if (task.rounds !== undefined) entry.rounds = task.rounds;
  if (task.logPath) entry.logPath = task.logPath;
  const attempts = slimTaskAttempts(task.attempts);
  if (attempts) entry.attempts = attempts;
  return entry;
}

function isRunningStatus(status: JobSnapshot['status']): boolean {
  return status === 'running' || status === 'cancelling';
}

function buildEnvelope<T extends Record<string, unknown>>(job: JobSnapshot, extra: T): Record<string, unknown> {
  const running = isRunningStatus(job.status);
  const env: Record<string, unknown> = {
    job_id: job.job_id,
    kind: job.kind,
    status: job.status,
    startedAt: job.startedAt,
  };
  if (job.finishedAt) env.finishedAt = job.finishedAt;
  env.usedAgents = job.usedAgents;
  if (job.exitCode !== undefined) env.exitCode = job.exitCode;
  if (job.completion !== undefined) env.completion = job.completion;
  if (job.rounds !== undefined) env.rounds = job.rounds;
  if (running && job.round !== undefined) env.round = job.round;
  if (job.logPath) env.logPath = job.logPath;
  if (job.note) env.note = job.note;
  if (running && job.elapsedSec !== undefined) env.elapsedSec = job.elapsedSec;
  if (running && job.idleSec !== undefined) env.idleSec = job.idleSec;
  if (running && job.lastLine !== undefined) env.lastLine = job.lastLine;
  Object.assign(env, extra);
  return env;
}

/** Fit parallel task outputs into maxChars of serialized JSON: small outputs stay whole, large ones share the rest equally. */
export function fitParallelPayload(
  envelopeBuilder: (tasks: PresentedParallelTask[]) => Record<string, unknown>,
  rawTasks: ParallelTaskResult[],
  maxChars = MAX_RESPONSE_CHARS,
  hintFor: (task: ParallelTaskResult) => string = task => `call get_job_result with task_index=${task.index} for more`
): Record<string, unknown> {
  const items = rawTasks.map(formatTaskBase);
  const whole = envelopeBuilder(items);
  if (JSON.stringify(whole).length <= maxChars) return whole;

  const overhead = JSON.stringify(envelopeBuilder(items.map(item => ({ ...item, output: '', truncated: true })))).length;
  let budget = Math.max(0, maxChars - overhead);
  const bySize = items.map((item, i) => ({ i, size: serializedLength(item.output) })).sort((a, b) => a.size - b.size);
  bySize.forEach(({ i, size }, position) => {
    const share = Math.floor(budget / (bySize.length - position));
    if (size > share) {
      items[i].output = truncateToSerialized(items[i].output, share, hintFor(rawTasks[i]));
      items[i].truncated = true;
    }
    budget -= serializedLength(items[i].output);
  });
  return envelopeBuilder(items);
}

const logHint = (logPath?: string) => (logPath ? `full log: ${logPath}` : 'full log not available');

/** Present the synchronous delegate_parallel response with the same compact structured format. */
export function presentSyncParallel(results: ParallelTaskResult[], maxChars = MAX_RESPONSE_CHARS): string {
  const payload = fitParallelPayload(tasks => ({ tasks }), results, maxChars, task => logHint(task.logPath));
  return JSON.stringify(payload);
}

/** Present get_job_status response for a single job (brief, no outputs, no ownerPid). */
export function presentJobStatus(job: JobSnapshot): Record<string, unknown> {
  const running = isRunningStatus(job.status);
  const extra: Record<string, unknown> = {};
  if (running && job.kind === 'delegate_parallel') {
    if (job.progress !== undefined) extra.progress = job.progress;
    if (job.queued !== undefined) extra.queued = job.queued;
    const tasks: Array<ParallelTaskSnapshot | ParallelRunningTaskSnapshot> = [];
    if (job.completedTasks) {
      for (const t of job.completedTasks) {
        tasks.push({
          index: t.index,
          usedAgent: t.usedAgent,
          exitCode: t.exitCode,
          ...(t.completion !== undefined ? { completion: t.completion } : {}),
          ...(t.rounds !== undefined ? { rounds: t.rounds } : {}),
        });
      }
    }
    if (job.runningTasks) {
      for (const r of job.runningTasks) tasks.push(r);
    }
    if (tasks.length > 0) extra.tasks = tasks;
  } else {
    const attempts = slimAttempts(job.attempts);
    if (attempts) extra.attempts = attempts;
  }
  return buildEnvelope(job, extra);
}

/** Present get_job_status list item. */
export function presentJobListItem(job: JobSnapshot): Record<string, unknown> {
  const item: Record<string, unknown> = {
    job_id: job.job_id,
    kind: job.kind,
    status: job.status,
    startedAt: job.startedAt,
    usedAgents: job.usedAgents,
  };
  if (job.finishedAt) item.finishedAt = job.finishedAt;
  if (job.exitCode !== undefined) item.exitCode = job.exitCode;
  if (job.completion !== undefined) item.completion = job.completion;
  if (job.rounds !== undefined) item.rounds = job.rounds;
  if (isRunningStatus(job.status) && job.round !== undefined) item.round = job.round;
  if (isRunningStatus(job.status) && job.elapsedSec !== undefined) item.elapsedSec = job.elapsedSec;
  return item;
}

/** Present cancel_job brief (no result/outputs, no ownerPid). */
export function presentCancelBrief(job: JobSnapshot): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (job.kind === 'delegate_parallel' && job.tasks && job.tasks.length > 0) {
    extra.tasks = job.tasks.map(t => ({
      index: t.index,
      usedAgent: t.usedAgent,
      exitCode: t.exitCode,
      ...(t.logPath ? { logPath: t.logPath } : {}),
    }));
  } else if (job.kind === 'delegate_parallel' && job.completedTasks && job.completedTasks.length > 0) {
    extra.tasks = job.completedTasks.map(t => ({
      index: t.index,
      usedAgent: t.usedAgent,
      exitCode: t.exitCode,
      ...(t.logPath ? { logPath: t.logPath } : {}),
    }));
  }
  return buildEnvelope(job, extra);
}

/** Present get_job_result response (supports task_index on running or finished parallel jobs). */
export function presentJobResult(
  job: JobSnapshot,
  taskIndex?: number,
  maxChars = MAX_RESPONSE_CHARS
): { payload: Record<string, unknown>; isError?: boolean } {
  const running = isRunningStatus(job.status);

  if (taskIndex !== undefined) {
    if (job.kind !== 'delegate_parallel') {
      return {
        isError: true,
        payload: { error: `task_index is only valid for delegate_parallel jobs (job ${job.job_id} is ${job.kind}).` },
      };
    }
    const available = job.tasks ?? job.completedTasks ?? [];
    const totalCount = job.totalTasks ?? available.length;
    const found = available.find(t => t.index === taskIndex);
    if (!found) {
      if (running && (totalCount === 0 || taskIndex < totalCount)) {
        return {
          isError: true,
          payload: { error: `Task ${taskIndex} for job ${job.job_id} has not finished yet.` },
        };
      }
      return {
        isError: true,
        payload: { error: `task_index ${taskIndex} is out of range for job ${job.job_id} (0..${Math.max(0, totalCount - 1)}).` },
      };
    }
    return {
      payload: fitParallelPayload(tasks => buildEnvelope(job, { tasks }), [found], maxChars, task => logHint(task.logPath)),
    };
  }

  if (running) {
    return { payload: presentJobStatus(job) };
  }

  if (job.kind === 'delegate_parallel' && job.tasks) {
    return {
      payload: fitParallelPayload(tasks => buildEnvelope(job, { tasks }), job.tasks, maxChars),
    };
  }

  // Non-parallel finished job.
  const attempts = slimAttempts(job.attempts);
  const baseExtra: Record<string, unknown> = {};
  if (attempts) baseExtra.attempts = attempts;
  const resultText = job.result ?? '';
  const whole = buildEnvelope(job, { ...baseExtra, result: resultText });
  if (JSON.stringify(whole).length <= maxChars) return { payload: whole };
  const overhead = JSON.stringify(buildEnvelope(job, { ...baseExtra, result: '', truncated: true })).length;
  return {
    payload: buildEnvelope(job, {
      ...baseExtra,
      result: truncateToSerialized(resultText, maxChars - overhead, logHint(job.logPath)),
      truncated: true,
    }),
  };
}
