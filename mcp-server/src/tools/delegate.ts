import { dispatchJob, ToolContext, ToolResponse } from './execution.js';
import { z } from 'zod';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { delegateParallel } from '../services/dispatcher/parallel-service.js';
import { TaskType, SandboxMode, TargetAgent, FallbackAgent } from '../core/types.js';
import { DEFAULT_MODELS, DEFAULT_SANDBOX, DIFFICULTIES, describeDifficulty } from '../core/defaults.js';
import { capOutputTail } from '../core/logging.js';
import { validateWorkDir } from '../utils/validation.js';
import { formatAttempts, presentSyncParallel } from './job-presenter.js';

const DIFFICULTY_GUIDE = DIFFICULTIES.map((level) => {
  const use = {
    easy: 'mechanical or single-spot work, lookups, formatting, translation',
    normal: 'a clear feature, fix or test in a few files',
    hard: 'cross-file changes, tricky debugging, careful review',
    expert: 'architecture, concurrency, security, or a hard attempt that already failed',
  }[level];
  return `${level}: ${use} -> ${describeDifficulty(level)}`;
}).join('; ') + '. Prices are USD per 1M input/output tokens';

export const delegateTaskSchema = z.object({
  async: z.boolean().optional().default(true).describe('Return a job_id immediately and poll get_job_result; false waits synchronously.'),
  prompt: z
    .string()
    .min(1)
    .describe('The task prompt or instructions for the delegated subagent.'),
  task_type: z
    .enum(['analysis', 'implementation', 'review', 'scaffolding'])
    .optional()
    .default('implementation')
    .describe(
      `Task type guiding routing and model defaults across external (non-host) CLIs: on Claude hosts, analysis/scaffolding -> AGY (${DEFAULT_MODELS.agy.model} ${DEFAULT_MODELS.agy.effort}) and implementation/review -> Codex (${DEFAULT_MODELS.codex.model} ${DEFAULT_MODELS.codex.effort}); on AGY hosts (DELEGATION_HOST=agy), implementation/scaffolding -> Codex and review/analysis -> Claude (${DEFAULT_MODELS.claude.model} ${DEFAULT_MODELS.claude.effort}). The host's own provider is never auto-selected.`
    ),
  sandbox: z
    .enum(['read-only', 'workspace-write', 'danger-full-access'])
    .optional()
    .default(DEFAULT_SANDBOX)
    .describe(
      'Sandbox permission boundary. Defaults to workspace-write so the subagent can read and modify files under work_dir without any interactive approval. Use "read-only" only for pure analysis.'
    ),
  balance_quota: z
    .boolean()
    .optional()
    .default(true)
    .describe('Read the live subscription quota of the primary CLI before dispatch; when it is depleted or fails, read the others and route to the healthiest backend automatically.'),
  agent: z
    .enum(['auto', 'codex', 'claude', 'agy'])
    .optional()
    .default('auto')
    .describe('Primary agent backend. Defaults to "auto": routes by task_type and live quota health across the two external (non-host) CLIs (e.g., agy+codex on Claude hosts, codex+claude on AGY hosts). Pass a provider name explicitly to pin it.'),
  fallback_agent: z
    .enum(['codex', 'claude', 'agy', 'none'])
    .optional()
    .describe('Explicit fallback provider if primary fails or is depleted. \"none\" pins the run to the primary: no quota-based promotion and no failover.'),
  external_only: z
    .boolean()
    .optional()
    .default(false)
    .describe("Never run this task on the host's own provider (a host-provider agent or fallback_agent is ignored). When the quota check finds no usable external CLI, return exit 75 at once without launching anything; the check is skipped if balance_quota is false or fallback_agent is \"none\"."),
  difficulty: z
    .enum(DIFFICULTIES)
    .optional()
    .describe(`Judge this yourself for every task; never ask the user. Sets model and effort for whichever CLI runs; choose the lowest level that fits, explicit *_model / *_effort win. ${DIFFICULTY_GUIDE}.`),
  work_dir: z
    .string()
    .min(1)
    .describe('Absolute path to existing working directory for the subagent.'),
  agy_model: z
    .string()
    .optional()
    .describe(`Model override for Antigravity. Default ${DEFAULT_MODELS.agy.model}; supports gemini-helium, gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-pro-orchestrator-neon, gemini-pro-orchestrator, claude-opus-5-5, or claude-sonnet-5-5.`),
  agy_effort: z
    .enum(['low', 'medium', 'high', 'xhigh', 'max'])
    .optional()
    .describe(`Reasoning effort for Antigravity (low|medium|high|xhigh|max). Default ${DEFAULT_MODELS.agy.effort}.`),
  claude_model: z
    .string()
    .optional()
    .describe(`Model override for the Claude CLI subagent. Default ${DEFAULT_MODELS.claude.model}.`),
  claude_effort: z
    .string()
    .optional()
    .describe(`Reasoning effort for the Claude CLI subagent. Default ${DEFAULT_MODELS.claude.effort}.`),
  codex_model: z
    .string()
    .optional()
    .describe(`Model override for the Codex CLI subagent. Default ${DEFAULT_MODELS.codex.model}.`),
  codex_effort: z
    .string()
    .optional()
    .describe(`Reasoning effort for the Codex CLI subagent. Default ${DEFAULT_MODELS.codex.effort}.`),
  codex_ephemeral: z
    .boolean()
    .optional()
    .describe('Optional override for Codex thread persistence. Unset (default): persistent goal mode for write-capable implementation/scaffolding runs, ephemeral otherwise. Set true for ephemeral thread with no goal instructions. Set false for persistent thread.'),
  timeout_sec: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .default(0)
    .describe('Optional total execution timeout budget in seconds across all continuation rounds. Default 0 = no limit (wait until the subagent finishes).'),
  max_continuations: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .describe('Maximum auto-continuation rounds when a write-capable implementation/scaffolding child exits 0 with DELEGATION_STATUS: partial (0-10; default 3 or AGENT_DELEGATION_MAX_CONTINUATIONS). For Codex goal runs, a missing status line also triggers at most one resume. 0 disables auto-continue while keeping the contract and status parsing.'),
});

export type DelegateTaskInput = z.input<typeof delegateTaskSchema>;

export async function handleDelegateTask(rawInput: DelegateTaskInput, context: ToolContext = {}): Promise<ToolResponse> {
  const dirCheck = validateWorkDir(rawInput.work_dir);
  if (!dirCheck.valid) {
    return {
      isError: true,
      content: [{ type: 'text', text: dirCheck.error! }],
    };
  }

  const input = delegateTaskSchema.parse(rawInput);
  if (input.async) return dispatchJob('delegate_task', jobContext => handleDelegateTask({ ...input, async: false }, jobContext));
  try {
    const result = await delegateTask({
      prompt: input.prompt,
      taskType: input.task_type as TaskType,
      sandbox: input.sandbox as SandboxMode,
      balanceQuota: input.balance_quota,
      agent: input.agent as TargetAgent,
      fallbackAgent: input.fallback_agent as FallbackAgent,
      externalOnly: input.external_only,
      workDir: input.work_dir,
      difficulty: input.difficulty,
      signal: context.signal,
      onProgress: context.onProgress,
      onRound: context.onRound,
      agyModel: input.agy_model,
      agyEffort: input.agy_effort,
      claudeModel: input.claude_model,
      claudeEffort: input.claude_effort,
      codexModel: input.codex_model,
      codexEffort: input.codex_effort,
      codexEphemeral: input.codex_ephemeral,
      timeoutSec: input.timeout_sec,
      maxContinuations: input.max_continuations,
    });

    context.onResult?.(result);
    const textOutput = result.output || result.stdout || result.stderr;
    const logInfo = result.logPath ? `Log: ${result.logPath}\n` : '';
    const completionInfo = `Completion: ${result.completion} (rounds: ${result.rounds})`;
    const attemptsInfo = formatAttempts(result.attempts);

    if (result.exitCode !== 0) {
      const parts: string[] = [];
      if (result.stdout && result.stdout.trim()) {
        parts.push(`Stdout:\n${capOutputTail(result.stdout, 10000, result.logPath)}`);
      }
      if (result.stderr && result.stderr.trim()) {
        parts.push(`Stderr:\n${capOutputTail(result.stderr, 4000, result.logPath)}`);
      }
      const failureDetails = parts.length > 0 ? parts.join('\n\n') : (capOutputTail(textOutput, 10000, result.logPath) || 'No output recorded.');

      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Delegation to [${result.usedAgent}] failed (Exit ${result.exitCode}):\n${completionInfo}\n${logInfo}\n${failureDetails}${attemptsInfo}${result.handoff ? `\n\nHand-off for the next worker:\n${result.handoff}` : ''}`,
          },
        ],
      };
    }

    const cappedOutput = capOutputTail(textOutput, 20000, result.logPath);
    return {
      content: [
        {
          type: 'text',
          text: `[Delegated to ${result.usedAgent}] (Duration: ${Math.round(result.durationMs / 1000)}s, ${completionInfo})\n${logInfo}\n${cappedOutput}${attemptsInfo}`,
        },
      ],
    };
  } catch (error: any) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Unexpected delegation error: ${error?.message || String(error)}`,
        },
      ],
    };
  }
}

export const delegateParallelSchema = z.object({
  async: z.boolean().optional().default(true).describe('Return a job_id immediately and poll get_job_result; false waits synchronously.'),
  tasks: z
    .array(z.string().min(1))
    .min(1)
    .describe('List of task prompts to execute in parallel.'),
  task_type: z
    .enum(['analysis', 'implementation', 'review', 'scaffolding'])
    .optional()
    .default('implementation')
    .describe(
      `Task type guiding routing and model defaults across external (non-host) CLIs: on Claude hosts, analysis/scaffolding -> AGY (${DEFAULT_MODELS.agy.model} ${DEFAULT_MODELS.agy.effort}) and implementation/review -> Codex (${DEFAULT_MODELS.codex.model} ${DEFAULT_MODELS.codex.effort}); on AGY hosts (DELEGATION_HOST=agy), implementation/scaffolding -> Codex and review/analysis -> Claude (${DEFAULT_MODELS.claude.model} ${DEFAULT_MODELS.claude.effort}). The host's own provider is never auto-selected.`
    ),
  sandbox: z
    .enum(['read-only', 'workspace-write', 'danger-full-access'])
    .optional()
    .default(DEFAULT_SANDBOX)
    .describe('Sandbox boundary for batch execution. Defaults to workspace-write so workers can edit files without approval prompts.'),
  balance_quota: z
    .boolean()
    .optional()
    .default(true)
    .describe('Read the quota of the CLI assigned to each task before dispatch; when it is depleted or fails, read the others and route to the healthiest external CLI automatically.'),
  agent: z
    .enum(['auto', 'codex', 'claude', 'agy'])
    .optional()
    .default('auto')
    .describe('Agent backend for parallel workers. "auto" spreads the batch round-robin across the external CLIs with per-task quota failover.'),
  fallback_agent: z
    .enum(['codex', 'claude', 'agy', 'none'])
    .optional()
    .describe('Explicit fallback provider if primary fails or is depleted. \"none\" pins the run to the primary: no quota-based promotion and no failover.'),
  max_concurrency: z
    .number()
    .int()
    .min(1)
    .max(16)
    .optional()
    .default(4)
    .describe('Maximum concurrent subagent workers.'),
  difficulty: z
    .union([z.enum(DIFFICULTIES), z.array(z.enum(DIFFICULTIES))])
    .optional()
    .describe(`Judge this yourself; never ask the user. An array with one level per task, or one level for the whole batch. Choose the lowest level that fits; explicit *_model / *_effort win. ${DIFFICULTY_GUIDE}.`),
  work_dir: z
    .string()
    .min(1)
    .describe('Absolute path to existing working directory for the subagent.'),
  agy_model: z
    .string()
    .optional()
    .describe(`Model override for Antigravity. Default ${DEFAULT_MODELS.agy.model}; supports gemini-helium, gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-pro-orchestrator-neon, gemini-pro-orchestrator, claude-opus-5-5, or claude-sonnet-5-5.`),
  agy_effort: z
    .enum(['low', 'medium', 'high', 'xhigh', 'max'])
    .optional()
    .describe(`Reasoning effort for Antigravity (low|medium|high|xhigh|max). Default ${DEFAULT_MODELS.agy.effort}.`),
  claude_model: z
    .string()
    .optional()
    .describe(`Model override for the Claude CLI subagent. Default ${DEFAULT_MODELS.claude.model}.`),
  claude_effort: z
    .string()
    .optional()
    .describe(`Reasoning effort for the Claude CLI subagent. Default ${DEFAULT_MODELS.claude.effort}.`),
  codex_model: z
    .string()
    .optional()
    .describe(`Model override for the Codex CLI subagent. Default ${DEFAULT_MODELS.codex.model}.`),
  codex_effort: z
    .string()
    .optional()
    .describe(`Reasoning effort for the Codex CLI subagent. Default ${DEFAULT_MODELS.codex.effort}.`),
  codex_ephemeral: z
    .boolean()
    .optional()
    .describe('Optional override for Codex thread persistence. Unset (default): persistent goal mode for write-capable implementation/scaffolding runs, ephemeral otherwise. Set true for ephemeral thread with no goal instructions. Set false for persistent thread.'),
  timeout_sec: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .default(0)
    .describe('Optional total execution timeout budget in seconds per task across continuation rounds. Default 0 = no limit (wait until each subagent finishes).'),
  max_continuations: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .describe('Maximum auto-continuation rounds per task when a write-capable implementation/scaffolding child exits 0 with DELEGATION_STATUS: partial (0-10; default 3 or AGENT_DELEGATION_MAX_CONTINUATIONS). For Codex goal runs, a missing status line also triggers at most one resume. 0 disables auto-continue while keeping the contract and status parsing.'),
});

export type DelegateParallelInput = z.input<typeof delegateParallelSchema>;

export async function handleDelegateParallel(rawInput: DelegateParallelInput, context: ToolContext = {}): Promise<ToolResponse> {
  const dirCheck = validateWorkDir(rawInput.work_dir);
  if (!dirCheck.valid) {
    return {
      isError: true,
      content: [{ type: 'text', text: dirCheck.error! }],
    };
  }

  const input = delegateParallelSchema.parse(rawInput);
  if (Array.isArray(input.difficulty) && input.difficulty.length !== input.tasks.length) {
    return {
      isError: true,
      content: [{ type: 'text', text: `difficulty has ${input.difficulty.length} entries for ${input.tasks.length} tasks; pass one level per task or a single level.` }],
    };
  }
  if (input.async) return dispatchJob('delegate_parallel', jobContext => handleDelegateParallel({ ...input, async: false }, jobContext));
  try {
    context.parallel?.setTotal(input.tasks.length);
    const results = await delegateParallel({
      tasks: input.tasks,
      taskType: input.task_type as TaskType,
      sandbox: input.sandbox as SandboxMode,
      balanceQuota: input.balance_quota,
      agent: input.agent as TargetAgent,
      fallbackAgent: input.fallback_agent as FallbackAgent,
      maxConcurrency: input.max_concurrency,
      workDir: input.work_dir,
      difficulty: input.difficulty,
      timeoutSec: input.timeout_sec,
      maxContinuations: input.max_continuations,
      agyModel: input.agy_model,
      agyEffort: input.agy_effort,
      claudeModel: input.claude_model,
      claudeEffort: input.claude_effort,
      codexModel: input.codex_model,
      codexEffort: input.codex_effort,
      codexEphemeral: input.codex_ephemeral,
      signal: context.signal,
      onProgress: context.onProgress,
      onTaskStart: context.parallel?.onTaskStart,
      onTaskProgress: context.parallel?.onTaskProgress,
      onTaskRound: context.parallel?.onTaskRound,
      onTaskFinish: context.parallel?.onTaskFinish,
    });

    context.onResult?.(results);
    return {
      isError: results.some(result => result.exitCode !== 0),
      content: [
        {
          type: 'text',
          text: presentSyncParallel(results),
        },
      ],
    };
  } catch (error: any) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Parallel delegation error: ${error?.message || String(error)}`,
        },
      ],
    };
  }
}
