import { dispatchJob, ToolContext, ToolResponse } from './execution.js';
import { z } from 'zod';
import { delegateTask } from '../services/dispatcher/delegate-service.js';
import { delegateParallel } from '../services/dispatcher/parallel-service.js';
import { TaskType, SandboxMode, TargetAgent, FallbackAgent } from '../core/types.js';
import { DEFAULT_MODELS, DEFAULT_SANDBOX } from '../core/defaults.js';
import { capOutputTail } from '../core/logging.js';
import { validateWorkDir } from '../utils/validation.js';
import { formatAttempts, presentSyncParallel } from './job-presenter.js';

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
    .default(true)
    .describe('Set false to keep a persistent Codex thread, required by goal tools (create_goal/update_goal). Default true.'),
  timeout_sec: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .default(0)
    .describe('Optional execution timeout in seconds. Default 0 = no limit (wait until the subagent finishes).'),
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
      workDir: input.work_dir,
      signal: context.signal,
      onProgress: context.onProgress,
      agyModel: input.agy_model,
      agyEffort: input.agy_effort,
      claudeModel: input.claude_model,
      claudeEffort: input.claude_effort,
      codexModel: input.codex_model,
      codexEffort: input.codex_effort,
      codexEphemeral: input.codex_ephemeral,
      timeoutSec: input.timeout_sec,
    });

    context.onResult?.(result);
    const textOutput = result.output || result.stdout || result.stderr;
    const logInfo = result.logPath ? `Log: ${result.logPath}\n` : '';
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
            text: `Delegation to [${result.usedAgent}] failed (Exit ${result.exitCode}):\n${logInfo}\n${failureDetails}${attemptsInfo}`,
          },
        ],
      };
    }

    const cappedOutput = capOutputTail(textOutput, 20000, result.logPath);
    return {
      content: [
        {
          type: 'text',
          text: `[Delegated to ${result.usedAgent}] (Duration: ${Math.round(result.durationMs / 1000)}s)\n${logInfo}\n${cappedOutput}${attemptsInfo}`,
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
    .default(true)
    .describe('Set false to keep a persistent Codex thread, required by goal tools (create_goal/update_goal). Default true.'),
  timeout_sec: z
    .number()
    .int()
    .min(0)
    .max(86400)
    .optional()
    .default(0)
    .describe('Optional execution timeout in seconds per task. Default 0 = no limit (wait until each subagent finishes).'),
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
      timeoutSec: input.timeout_sec,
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
