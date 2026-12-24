import { randomBytes } from 'node:crypto';
import { EXIT_CODES, DelegationAttempt, CompletionStatus } from '../../core/types.js';
import type { ParallelTaskResult } from '../dispatcher/parallel-service.js';
import { appendTail, extractLastLine } from '../../core/text.js';
import { JobStore } from './job-store.js';

export type JobStatus = 'running' | 'cancelling' | 'succeeded' | 'incomplete' | 'failed' | 'cancelled' | 'timed_out' | 'interrupted';

export interface ParallelTaskSnapshot {
  index: number;
  usedAgent: string;
  exitCode: number;
  completion?: CompletionStatus;
  rounds?: number;
}

export interface ParallelRunningTaskSnapshot {
  index: number;
  agent: string;
  elapsedSec: number;
  idleSec?: number;
  lastLine?: string;
  round?: number;
}

export interface ParallelProgressCallbacks {
  setTotal: (total: number) => void;
  onTaskStart: (index: number, agent: string) => void;
  onTaskProgress: (index: number, agent: string, text?: string) => void;
  onTaskRound?: (index: number, round: number, agent: string) => void;
  onRound?: (round: number, agent: string) => void;
  onTaskFinish: (result: ParallelTaskResult) => void;
}

export interface JobOutcome {
  exitCode: number;
  result: string;
  usedAgents?: string[];
  attempts?: DelegationAttempt[];
  logPath?: string;
  tasks?: ParallelTaskResult[];
  completion?: CompletionStatus;
  rounds?: number;
}

export interface JobSnapshot {
  job_id: string;
  kind: string;
  status: JobStatus;
  startedAt: string;
  finishedAt?: string;
  usedAgents: string[];
  exitCode?: number;
  result?: string;
  attempts?: DelegationAttempt[];
  logPath?: string;
  ownerPid?: number;
  note?: string;
  elapsedSec?: number;
  idleSec?: number;
  lastLine?: string;
  round?: number;
  rounds?: number;
  completion?: CompletionStatus;
  tasks?: ParallelTaskResult[];
  totalTasks?: number;
  progress?: string;
  queued?: number;
  completedTasks?: ParallelTaskResult[];
  runningTasks?: ParallelRunningTaskSnapshot[];
}

interface RunningTaskState {
  index: number;
  agent: string;
  startedAt: number;
  lastOutputAt?: number;
  tail: string;
  round?: number;
}

interface Job {
  snapshot: JobSnapshot;
  controller: AbortController;
  done: Promise<void>;
  lastOutputAt?: number;
  tail: string;
  totalTasks?: number;
  runningTasks: Map<number, RunningTaskState>;
  completedTasks: Map<number, ParallelTaskResult>;
}

/** Running jobs never expire; completed jobs are bounded by age and count. */
export class JobRegistry {
  private readonly jobs = new Map<string, Job>();
  constructor(private readonly maxFinished = 50, private readonly retentionMs = 3600000, private readonly store?: JobStore) { this.store?.prune(); }

  private prune() {
    const finished = [...this.jobs.values()].reverse().filter(j => j.snapshot.finishedAt)
      .sort((a, b) => Date.parse(b.snapshot.finishedAt!) - Date.parse(a.snapshot.finishedAt!));
    for (const [index, job] of finished.entries()) {
      if (index >= this.maxFinished || Date.now() - Date.parse(job.snapshot.finishedAt!) >= this.retentionMs) {
        this.jobs.delete(job.snapshot.job_id);
      }
    }
  }

  start(
    kind: string,
    run: (
      signal: AbortSignal,
      onAgent: (agent: string, text?: string) => void,
      parallel: ParallelProgressCallbacks
    ) => Promise<JobOutcome>
  ): JobSnapshot {
    this.prune();
    let id: string;
    do { id = randomBytes(6).toString('hex'); } while (this.jobs.has(id));
    const job: Job = {
      snapshot: { job_id: id, kind, status: 'running', startedAt: new Date().toISOString(), usedAgents: [], ownerPid: process.pid },
      controller: new AbortController(),
      done: Promise.resolve(),
      tail: '',
      runningTasks: new Map(),
      completedTasks: new Map(),
    };
    this.jobs.set(id, job);
    this.store?.write(job.snapshot);
    const dispatched = this.copy(job);

    const onAgent = (agent: string, text?: string) => {
      if (!job.snapshot.usedAgents.includes(agent)) job.snapshot.usedAgents.push(agent);
      if (text) {
        job.lastOutputAt = Date.now();
        job.tail = appendTail(job.tail, text);
      }
    };

    const parallel: ParallelProgressCallbacks = {
      setTotal: (total: number) => {
        job.totalTasks = total;
        job.snapshot.totalTasks = total;
      },
      onTaskStart: (index: number, agent: string) => {
        if (!job.snapshot.usedAgents.includes(agent)) job.snapshot.usedAgents.push(agent);
        job.runningTasks.set(index, { index, agent, startedAt: Date.now(), tail: '' });
      },
      onTaskProgress: (index: number, agent: string, text?: string) => {
        if (!job.snapshot.usedAgents.includes(agent)) job.snapshot.usedAgents.push(agent);
        const existing = job.runningTasks.get(index);
        if (existing) {
          existing.agent = agent;
          if (text) {
            existing.lastOutputAt = Date.now();
            existing.tail = appendTail(existing.tail, text);
          }
        }
      },
      onTaskRound: (index: number, round: number, agent: string) => {
        if (!job.snapshot.usedAgents.includes(agent)) job.snapshot.usedAgents.push(agent);
        const existing = job.runningTasks.get(index);
        if (existing) {
          existing.agent = agent;
          existing.round = round;
        }
      },
      onRound: (round: number, agent: string) => {
        job.snapshot.round = round;
        if (!job.snapshot.usedAgents.includes(agent)) job.snapshot.usedAgents.push(agent);
      },
      onTaskFinish: (result: ParallelTaskResult) => {
        job.runningTasks.delete(result.index);
        job.completedTasks.set(result.index, result);
        if (result.usedAgent && !job.snapshot.usedAgents.includes(result.usedAgent)) {
          job.snapshot.usedAgents.push(result.usedAgent);
        }
        // Finished tasks must outlive a server that dies before the batch completes.
        this.store?.write(this.copy(job));
      },
    };

    job.done = Promise.resolve().then(() => run(job.controller.signal, onAgent, parallel)).then(outcome => {
      Object.assign(job.snapshot, {
        exitCode: job.controller.signal.aborted ? EXIT_CODES.CANCELLED : outcome.exitCode,
        result: outcome.result,
        attempts: outcome.attempts,
        logPath: outcome.logPath,
        tasks: outcome.tasks,
        completion: outcome.completion,
        rounds: outcome.rounds,
      });
      delete job.snapshot.round;
      if (outcome.usedAgents) job.snapshot.usedAgents = [...new Set([...job.snapshot.usedAgents, ...outcome.usedAgents])];
      const finalCompletion = outcome.completion;
      job.snapshot.status = job.controller.signal.aborted || outcome.exitCode === EXIT_CODES.CANCELLED ? 'cancelled'
        : outcome.exitCode === EXIT_CODES.TIMEOUT ? 'timed_out'
        : outcome.exitCode === 0
          ? (finalCompletion === 'partial' || finalCompletion === 'blocked' ? 'incomplete' : 'succeeded')
          : 'failed';
    }, error => {
      job.snapshot.status = job.controller.signal.aborted ? 'cancelled' : 'failed';
      job.snapshot.exitCode = job.controller.signal.aborted ? EXIT_CODES.CANCELLED : EXIT_CODES.GENERIC_FAILURE;
      job.snapshot.result = error instanceof Error ? error.message : String(error);
    }).finally(() => {
      job.snapshot.finishedAt = new Date().toISOString();
      this.store?.write(job.snapshot);
      this.prune();
    });
    return dispatched;
  }

  private copy(job: Job): JobSnapshot {
    const running = job.snapshot.status === 'running' || job.snapshot.status === 'cancelling';
    const now = Date.now();
    const snap: JobSnapshot = {
      ...job.snapshot,
      usedAgents: [...job.snapshot.usedAgents],
      attempts: job.snapshot.attempts ? [...job.snapshot.attempts] : undefined,
      tasks: job.snapshot.tasks ? [...job.snapshot.tasks] : undefined,
    };
    if (running) {
      snap.elapsedSec = Math.floor((now - Date.parse(job.snapshot.startedAt)) / 1000);
      if (job.lastOutputAt !== undefined) {
        snap.idleSec = Math.floor((now - job.lastOutputAt) / 1000);
        snap.lastLine = extractLastLine(job.tail, 160);
      }
      if (job.totalTasks !== undefined) {
        const doneCount = job.completedTasks.size;
        const runningCount = job.runningTasks.size;
        snap.totalTasks = job.totalTasks;
        snap.progress = `${doneCount}/${job.totalTasks} done`;
        snap.queued = Math.max(0, job.totalTasks - doneCount - runningCount);
        snap.completedTasks = [...job.completedTasks.values()].sort((a, b) => a.index - b.index);
        snap.runningTasks = [...job.runningTasks.values()]
          .sort((a, b) => a.index - b.index)
          .map(r => ({
            index: r.index,
            agent: r.agent,
            elapsedSec: Math.floor((now - r.startedAt) / 1000),
            ...(r.round !== undefined ? { round: r.round } : {}),
            ...(r.lastOutputAt !== undefined
              ? { idleSec: Math.floor((now - r.lastOutputAt) / 1000), lastLine: extractLastLine(r.tail, 80) }
              : {}),
          }));
      }
    }
    return snap;
  }

  get(id: string): JobSnapshot | undefined {
    this.prune(); const job = this.jobs.get(id);
    if (job) return this.copy(job);
    const snapshot = this.store?.read(id);
    if (snapshot && (snapshot.status === 'running' || snapshot.status === 'cancelling')) {
      let alive = false;
      if (snapshot.ownerPid && snapshot.ownerPid !== process.pid) {
        try { process.kill(snapshot.ownerPid, 0); alive = true; } catch (error: any) { alive = error?.code === 'EPERM'; }
      }
      // Activity fields on disk date from the last write, so they are stale here.
      delete snapshot.runningTasks;
      delete snapshot.queued;
      delete snapshot.idleSec;
      delete snapshot.lastLine;
      snapshot.elapsedSec = Math.floor((Date.now() - Date.parse(snapshot.startedAt)) / 1000);
      if (alive) snapshot.note = 'Another server process owns this job.';
      else {
        snapshot.status = 'interrupted';
        snapshot.tasks = snapshot.completedTasks;
        const finished = snapshot.totalTasks ? ` ${snapshot.tasks?.length ?? 0} of ${snapshot.totalTasks} tasks had finished.` : '';
        snapshot.note = `Server stopped before the job finished.${finished} Check the working tree for partial changes, then dispatch the rest again.`;
      }
    }
    return snapshot;
  }
  list(): JobSnapshot[] { this.prune(); return [...this.jobs.values()].map(job => this.copy(job)); }

  async wait(id: string, waitSec = 25): Promise<JobSnapshot | undefined> {
    this.prune();
    const job = this.jobs.get(id);
    if (!job) {
      const deadline = Date.now() + Math.min(50, waitSec) * 1000;
      let snapshot = this.get(id);
      while (snapshot?.status === 'running' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, Math.min(1000, deadline - Date.now())));
        snapshot = this.get(id);
      }
      return snapshot;
    }
    if ((job.snapshot.status === 'running' || job.snapshot.status === 'cancelling') && waitSec > 0) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([job.done, new Promise<void>(resolve => { timer = setTimeout(resolve, Math.min(50, waitSec) * 1000); })]);
      } finally { if (timer) clearTimeout(timer); }
    }
    return this.copy(job);
  }

  async cancel(id: string, settleTimeoutMs = 5000): Promise<JobSnapshot | undefined> {
    const job = this.jobs.get(id);
    if (!job) {
      const snapshot = this.get(id);
      if (snapshot?.status === 'running') snapshot.note = 'This job is owned by another server process and cannot be cancelled from here.';
      return snapshot;
    }
    if (job.snapshot.status === 'running' || job.snapshot.status === 'cancelling') {
      if (job.snapshot.status === 'running') {
        job.controller.abort();
      }
      let timer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), settleTimeoutMs);
      });
      try {
        const race = await Promise.race([
          job.done.then(() => 'done' as const),
          timeoutPromise,
        ]);
        if (race === 'timeout' && (job.snapshot.status === 'running' || job.snapshot.status === 'cancelling')) {
          job.snapshot.status = 'cancelling';
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return this.copy(job);
  }

  async abortAll(settleTimeoutMs = 5000): Promise<void> {
    const running = [...this.jobs.values()].filter(job => job.snapshot.status === 'running' || job.snapshot.status === 'cancelling');
    for (const job of running) { job.snapshot.note = 'Cancelled because the MCP server shut down (host session ended or restarted).'; job.controller.abort(); }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, settleTimeoutMs); });
    try {
      await Promise.race([Promise.all(running.map(job => job.done)), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      for (const job of running) this.store?.write(this.copy(job));
    }
  }
}

export const jobRegistry = new JobRegistry(50, 3600000, new JobStore());
