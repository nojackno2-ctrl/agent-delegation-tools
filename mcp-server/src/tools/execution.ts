import { EXIT_CODES, DelegationAttempt } from '../core/types.js';
import { jobRegistry, ParallelProgressCallbacks } from '../services/jobs/job-registry.js';
import type { ParallelTaskResult } from '../services/dispatcher/parallel-service.js';

export interface ResultPayload {
  exitCode: number;
  usedAgent?: string;
  attempts?: DelegationAttempt[];
  logPath?: string;
}

export interface ToolContext {
  signal?: AbortSignal;
  onProgress?: (agent: string, text?: string) => void;
  onResult?: (result: ResultPayload | ResultPayload[]) => void;
  parallel?: ParallelProgressCallbacks;
}
export interface ToolResponse { [key: string]: unknown; isError?: boolean; content: { type: 'text'; text: string }[] }

/** Reuses the synchronous formatter so async results retain the same diagnostics. */
export function dispatchJob(kind: string, run: (context: ToolContext) => Promise<ToolResponse>): ToolResponse {
  const job = jobRegistry.start(kind, async (signal, onProgress, parallel) => {
    let exitCode: number | undefined;
    const usedAgents: string[] = [];
    const allAttempts: DelegationAttempt[] = [];
    let logPath: string | undefined;
    let tasks: ParallelTaskResult[] | undefined;
    const response = await run({ signal, onProgress, parallel, onResult: result => {
      const isParallel = Array.isArray(result);
      const results = isParallel ? result : [result];
      if (isParallel) tasks = result as ParallelTaskResult[];
      exitCode = results.find(r => r.exitCode === EXIT_CODES.CANCELLED)?.exitCode
        ?? results.find(r => r.exitCode === EXIT_CODES.TIMEOUT)?.exitCode
        ?? results.find(r => r.exitCode !== 0)?.exitCode ?? 0;
      for (const r of results) {
        if (r.usedAgent) usedAgents.push(r.usedAgent);
        if (r.attempts) allAttempts.push(...r.attempts);
        if (r.logPath && !logPath) logPath = r.logPath;
      }
    } });
    return {
      exitCode: exitCode ?? (response.isError ? EXIT_CODES.GENERIC_FAILURE : 0),
      usedAgents,
      attempts: allAttempts.length > 0 ? allAttempts : undefined,
      logPath,
      tasks,
      result: tasks ? '' : response.content.map(item => item.text).join('\n'),
    };
  });
  return { content: [{ type: 'text', text: JSON.stringify({ job_id: job.job_id, status: 'running', hint: 'Poll get_job_result (one call at a time, wait_sec=50) until finished; cancel_job stops the child process tree.' }) }] };
}

/** Activity notifications are throttled; heartbeat continues during quiet children. */
export function createProgressReporter(token: string | number | undefined,
  send: (notification: { method: 'notifications/progress'; params: { progressToken: string | number; progress: number; message: string } }) => Promise<void>,
  label: string, heartbeatMs = 15000, throttleMs = 5000) {
  const started = Date.now();
  let lastSent = -Infinity;
  let agent = label;
  let progress = 0;
  const emit = (force = false) => {
    if (token === undefined || (!force && Date.now() - lastSent < throttleMs)) return;
    lastSent = Date.now();
    void send({ method: 'notifications/progress', params: { progressToken: token, progress: ++progress,
      message: `${agent}: running for ${Math.floor((Date.now() - started) / 1000)}s` } }).catch(() => {});
  };
  const timer = token === undefined ? undefined : setInterval(() => emit(true), heartbeatMs);
  timer?.unref();
  return { onProgress: (name: string) => { agent = name; emit(); }, stop: () => { if (timer) clearInterval(timer); } };
}
