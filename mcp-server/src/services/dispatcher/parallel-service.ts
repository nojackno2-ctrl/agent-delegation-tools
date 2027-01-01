import { AgentName, TargetAgent, FallbackAgent, TaskType, SandboxMode, CompletionStatus, EXIT_CODES, DelegationAttempt } from '../../core/types.js';
import { delegateTask } from './delegate-service.js';
import { Difficulty, getExternalAgents } from '../../core/defaults.js';
import { capOutputTail, generateRunId } from '../../core/logging.js';

export interface ParallelTaskOptions {
  tasks: string[];
  taskType?: TaskType;
  sandbox?: SandboxMode;
  balanceQuota?: boolean;
  agent?: TargetAgent;
  fallbackAgent?: FallbackAgent;
  maxConcurrency?: number;
  workDir?: string;
  timeoutSec?: number;
  maxContinuations?: number;
  /** One difficulty for the whole batch, or one per task. */
  difficulty?: Difficulty | Difficulty[];
  agyModel?: string;
  agyEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  claudeModel?: string;
  claudeEffort?: string;
  codexModel?: string;
  codexEffort?: string;
  codexEphemeral?: boolean;
  signal?: AbortSignal;
  onProgress?: (agent: string, text?: string) => void;
  onTaskStart?: (index: number, agent: string) => void;
  onTaskProgress?: (index: number, agent: string, text?: string) => void;
  onTaskRound?: (index: number, round: number, agent: string) => void;
  onTaskFinish?: (result: ParallelTaskResult) => void;
}

export interface ParallelTaskResult {
  index: number;
  prompt: string;
  usedAgent: AgentName;
  exitCode: number;
  output: string;
  durationMs: number;
  attempts?: DelegationAttempt[];
  logPath?: string;
  completion?: CompletionStatus;
  rounds?: number;
}

export async function delegateParallel(options: ParallelTaskOptions): Promise<ParallelTaskResult[]> {
  const maxConcurrency = Math.max(1, Math.min(16, options.maxConcurrency || 4));
  const results: ParallelTaskResult[] = new Array(options.tasks.length);
  const baseRunId = generateRunId();

  let currentIndex = 0;

  // In "auto" mode the batch is spread round-robin over the two external CLIs so
  // one provider does not absorb the whole burst. delegateTask still fails over
  // per task when the assigned backend turns out to be depleted.
  const autoSpread = !options.agent || options.agent === 'auto';
  const externalAgents = getExternalAgents();

  async function worker() {
    while (currentIndex < options.tasks.length && !options.signal?.aborted) {
      const idx = currentIndex++;
      const prompt = options.tasks[idx];
      const cappedPrompt = prompt.slice(0, 120);

      const assignedAgent = autoSpread ? externalAgents[idx % externalAgents.length] : (options.agent || 'agy');
      options.onTaskStart?.(idx, assignedAgent);

      const res = await delegateTask({
        prompt,
        taskType: options.taskType,
        sandbox: options.sandbox,
        balanceQuota: options.balanceQuota !== false,
        agent: autoSpread ? externalAgents[idx % externalAgents.length] : options.agent,
        fallbackAgent: options.fallbackAgent,
        workDir: options.workDir,
        timeoutSec: options.timeoutSec,
        maxContinuations: options.maxContinuations,
        runId: `${baseRunId}-task-${idx}`,
        difficulty: Array.isArray(options.difficulty) ? options.difficulty[idx] : options.difficulty,
        agyModel: options.agyModel,
        agyEffort: options.agyEffort,
        claudeModel: options.claudeModel,
        claudeEffort: options.claudeEffort,
        codexModel: options.codexModel,
        codexEffort: options.codexEffort,
        codexEphemeral: options.codexEphemeral,
        signal: options.signal,
        onProgress: (agent, text) => {
          options.onTaskProgress?.(idx, agent, text);
          options.onProgress?.(agent, text);
        },
        onRound: (round, agent) => {
          options.onTaskRound?.(idx, round, agent);
        },
      });

      const taskResult: ParallelTaskResult = {
        index: idx,
        prompt: cappedPrompt,
        usedAgent: res.usedAgent,
        exitCode: res.exitCode,
        output: capOutputTail(res.output || res.stdout || res.stderr, 200000, res.logPath) + (res.handoff ? `\n\nHand-off for the next worker:\n${res.handoff}` : ''),
        durationMs: res.durationMs,
        attempts: res.attempts,
        logPath: res.logPath,
        completion: res.completion,
        rounds: res.rounds,
      };
      results[idx] = taskResult;
      options.onTaskFinish?.(taskResult);
    }
  }

  const workers = Array.from({ length: Math.min(maxConcurrency, options.tasks.length) }, () => worker());
  await Promise.all(workers);

  // Preserve task indices and report unscheduled work explicitly on cancellation.
  for (let idx = 0; idx < options.tasks.length; idx++) {
    if (!results[idx]) results[idx] = {
      index: idx,
      prompt: options.tasks[idx].slice(0, 120),
      usedAgent: autoSpread ? externalAgents[idx % externalAgents.length] : (options.agent as AgentName || 'agy'),
      exitCode: EXIT_CODES.CANCELLED,
      output: 'Task cancelled before dispatch.',
      durationMs: 0,
      attempts: [],
      completion: 'unknown',
      rounds: 0,
    };
  }

  return results;
}
