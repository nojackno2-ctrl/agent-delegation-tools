import { AgentName, TargetAgent, FallbackAgent, TaskType, SandboxMode, ExecutionResult, EXIT_CODES, DelegationAttempt } from '../../core/types.js';
import { evaluateProviderHealth, getAgentQuota, getDynamicQuotaHealth, markProviderDepleted, markProviderUnavailable, ProviderHealth } from '../quota/quota-service.js';
import { invokeAgy } from '../invokers/agy-invoker.js';
import { invokeCodex } from '../invokers/codex-invoker.js';
import { invokeClaude } from '../invokers/claude-invoker.js';
import { DEFAULT_MODELS, defaultAgentForTaskType, DEFAULT_SANDBOX, isExternalAgent, isWriteSandbox } from '../../core/defaults.js';
import { writeRunLog, generateRunId, truncateTail } from '../../core/logging.js';

export interface DelegateOptions {
  prompt: string;
  taskType?: TaskType;
  sandbox?: SandboxMode;
  balanceQuota?: boolean;
  agent?: TargetAgent;
  fallbackAgent?: FallbackAgent;
  workDir?: string;
  agyModel?: string;
  agyEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  claudeModel?: string;
  claudeEffort?: string;
  codexModel?: string;
  codexEffort?: string;
  codexEphemeral?: boolean;
  timeoutSec?: number;
  runId?: string;
  signal?: AbortSignal;
  onProgress?: (agent: string, text?: string) => void;
  /** Internal threshold (ms) before injecting failover hand-off note; defaults to 20000. */
  handoffThresholdMs?: number;
}

function rankHealthyAgents(
  healthMap: Record<AgentName, ProviderHealth>,
  explicitAgent: AgentName | null
): AgentName[] {
  const rank = (a: AgentName, b: AgentName) => {
    const externalDelta = Number(isExternalAgent(b)) - Number(isExternalAgent(a));
    if (externalDelta !== 0) return externalDelta;
    return healthMap[b].minRemainingPercent - healthMap[a].minRemainingPercent;
  };

  const available = (Object.keys(healthMap) as AgentName[]).filter((a) => healthMap[a].available);
  const externalsUsable = available.some((a) => isExternalAgent(a));

  // The Claude CLI joins the chain only when it was named explicitly or when
  // neither external CLI is usable.
  return available
    .filter((a) => isExternalAgent(a) || a === explicitAgent || !externalsUsable)
    .sort(rank);
}

export async function delegateTask(options: DelegateOptions): Promise<ExecutionResult & { usedAgent: AgentName; attempts: DelegationAttempt[]; logPath?: string }> {
  const taskType = options.taskType || 'implementation';
  const sandbox = options.sandbox || DEFAULT_SANDBOX;
  const balanceQuota = options.balanceQuota !== false;
  const runId = options.runId || generateRunId();

  // Auto-routing only ever picks an external CLI. The Claude CLI draws on the
  // same subscription as the parent agent, so delegating to it offloads context
  // but not quota; it is reachable only by naming it explicitly.
  const explicitAgent = options.agent && options.agent !== 'auto' ? options.agent : null;
  let primaryAgent: AgentName = explicitAgent ?? defaultAgentForTaskType(taskType);
  const agyModel = options.agyModel || DEFAULT_MODELS.agy.model;

  const fallbackChain: AgentName[] = [];
  if (options.signal?.aborted) {
    return { exitCode: EXIT_CODES.CANCELLED, stdout: '', stderr: 'Delegation cancelled.', durationMs: 0, cancelled: true, usedAgent: primaryAgent, attempts: [] };
  }
  const depth = parseInt(process.env.AGENT_DELEGATION_DEPTH || '0', 10);
  if (depth >= 1) {
    return { exitCode: EXIT_CODES.ALL_DEPLETED, stdout: '', stderr: `Refusing recursive delegation: AGENT_DELEGATION_DEPTH=${depth}.`, durationMs: 0, usedAgent: primaryAgent, attempts: [] };
  }
  if (options.fallbackAgent && options.fallbackAgent !== 'none') {
    if (options.fallbackAgent !== primaryAgent) {
      fallbackChain.push(options.fallbackAgent);
    }
  }

  // Dynamic quota-aware load balancing: check the primary's live quota first so
  // healthy runs skip querying the other CLIs. If the primary is unhealthy, fall
  // back to full dynamic ranking across all three CLIs. If the primary is healthy
  // but its run fails with a failover exit code, resolve the rest lazily once.
  // fallback_agent "none" pins the run to the routed primary: no promotion, no failover.
  //
  // healthyPrimary is set while the primary was healthy and the others are unread.
  let healthyPrimary: ProviderHealth | null = null;

  if (balanceQuota && options.fallbackAgent !== 'none' && !options.signal?.aborted) {
    try {
      const primaryPreRun = evaluateProviderHealth(
        await getAgentQuota(primaryAgent, { workDir: options.workDir, timeoutSec: 15 }),
        agyModel
      );

      if (primaryPreRun.available) {
        healthyPrimary = primaryPreRun;
      } else {
        const healthMap = await getDynamicQuotaHealth({ workDir: options.workDir, timeoutSec: 15, agyModel });
        const healthy = rankHealthyAgents(healthMap, explicitAgent);
        const primaryHealth = healthMap[primaryAgent];

        if (primaryHealth && !primaryHealth.available && healthy.length > 0) {
          // Primary is depleted or logged out: promote the best remaining backend.
          primaryAgent = healthy[0];
          fallbackChain.length = 0;
          fallbackChain.push(...healthy.slice(1));
        } else {
          // Primary is healthy; queue the rest as ordered failover candidates.
          for (const cand of healthy) {
            if (cand !== primaryAgent && !fallbackChain.includes(cand)) {
              fallbackChain.push(cand);
            }
          }
        }
      }
    } catch {
      // If the health query fails, proceed with the statically routed primary.
    }
  }

  const candidateAgents: AgentName[] = [primaryAgent, ...fallbackChain];

  let nextPrompt = options.prompt;
  async function executeOnAgent(agentName: AgentName): Promise<ExecutionResult> {
    switch (agentName) {
      case 'agy':
        return await invokeAgy({
          prompt: nextPrompt,
          mode: isWriteSandbox(sandbox) ? 'accept-edits' : 'plan',
          model: options.agyModel,
          effort: options.agyEffort,
          workDir: options.workDir,
          timeoutSec: options.timeoutSec,
          signal: options.signal,
          onProgress: options.onProgress,
        });
      case 'codex':
        return await invokeCodex({
          prompt: nextPrompt,
          sandbox,
          model: options.codexModel,
          effort: options.codexEffort,
          ephemeral: options.codexEphemeral,
          workDir: options.workDir,
          timeoutSec: options.timeoutSec,
          signal: options.signal,
          onProgress: options.onProgress,
        });
      case 'claude':
        return await invokeClaude({
          prompt: nextPrompt,
          mode: sandbox,
          model: options.claudeModel,
          effort: options.claudeEffort,
          workDir: options.workDir,
          timeoutSec: options.timeoutSec,
          signal: options.signal,
          onProgress: options.onProgress,
        });
    }
  }

  // Read the other CLIs only once every queued candidate has failed. The primary
  // keeps its pre-run health: its cache entry now says "depleted", which would
  // otherwise make the external CLIs look unusable and pull in the host's own.
  async function queueRemainingCandidates(failedIndex: number): Promise<void> {
    if (!healthyPrimary || failedIndex < candidateAgents.length - 1 || options.signal?.aborted) return;
    const primaryHealth = healthyPrimary;
    healthyPrimary = null;
    try {
      const healthMap = await getDynamicQuotaHealth({ workDir: options.workDir, timeoutSec: 15, agyModel });
      for (const cand of rankHealthyAgents({ ...healthMap, [primaryAgent]: primaryHealth }, explicitAgent)) {
        if (!candidateAgents.includes(cand)) candidateAgents.push(cand);
      }
    } catch {
      // If the health query fails, there is nothing further to fail over to.
    }
  }

  const attempts: DelegationAttempt[] = [];
  let lastResult: ExecutionResult & { logPath?: string } = {
    exitCode: EXIT_CODES.ALL_DEPLETED,
    stdout: '',
    stderr: 'No candidates available.',
    durationMs: 0,
  };

  for (let i = 0; i < candidateAgents.length; i++) {
    const currentAgent = candidateAgents[i];
    if (options.signal?.aborted) {
      return { ...lastResult, exitCode: EXIT_CODES.CANCELLED, stderr: 'Delegation cancelled.', cancelled: true, usedAgent: currentAgent, attempts };
    }
    const res = await executeOnAgent(currentAgent);
    const logPath = writeRunLog(runId, currentAgent, res.stdout, res.stderr);
    res.logPath = logPath;

    const rawOutput = (res.stderr && res.stderr.trim().length > 0) ? res.stderr : res.stdout;
    attempts.push({
      agent: currentAgent,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      outputTail: truncateTail(rawOutput, 1500),
    });

    if (options.signal?.aborted || res.exitCode === EXIT_CODES.CANCELLED) {
      return { ...res, exitCode: EXIT_CODES.CANCELLED, cancelled: true, usedAgent: currentAgent, attempts, logPath };
    }

    if (res.exitCode === EXIT_CODES.SUCCESS) {
      return {
        ...res,
        usedAgent: currentAgent,
        attempts,
        logPath,
      };
    }

    lastResult = { ...res, logPath };
    const handoffThresholdMs = options.handoffThresholdMs ?? 20000;
    if (isWriteSandbox(sandbox) && res.durationMs > handoffThresholdMs && [EXIT_CODES.QUOTA_EXCEEDED, EXIT_CODES.CONFIG_AUTH_ERROR, EXIT_CODES.ENVIRONMENT_FAILURE].includes(res.exitCode as 10 | 78 | 79)) {
      const reason = res.exitCode === EXIT_CODES.QUOTA_EXCEEDED ? 'usage limit' : res.exitCode === EXIT_CODES.CONFIG_AUTH_ERROR ? 'auth' : 'environment';
      nextPrompt = `The previous agent (${currentAgent}) stopped before finishing (${reason}); the working tree may contain its partial changes. Inspect git status and git diff first, keep what is correct, fix the rest and complete the task.\n\n${options.prompt}`;
    }

    // Only quota exhaustion marks depletion; configuration/environment failures
    // skip to the next backend without changing subscription health.
    if (res.exitCode === EXIT_CODES.QUOTA_EXCEEDED) {
      markProviderDepleted(currentAgent, agyModel);
      await queueRemainingCandidates(i);
      continue;
    }

    if (res.exitCode === EXIT_CODES.CONFIG_AUTH_ERROR) {
      markProviderUnavailable(currentAgent, 'unavailable', res.stderr || 'Configuration or authentication error.');
      await queueRemainingCandidates(i);
      continue;
    }

    if (res.exitCode === EXIT_CODES.ENVIRONMENT_FAILURE) {
      await queueRemainingCandidates(i);
      continue;
    }

    // For other exit codes, break and return
    return {
      ...res,
      usedAgent: currentAgent,
      attempts,
      logPath,
    };
  }

  if (options.signal?.aborted) {
    return { ...lastResult, exitCode: EXIT_CODES.CANCELLED, stderr: 'Delegation cancelled.', cancelled: true, usedAgent: candidateAgents[candidateAgents.length - 1], attempts };
  }

  return {
    ...lastResult,
    usedAgent: candidateAgents[candidateAgents.length - 1] || primaryAgent,
    attempts,
    logPath: lastResult.logPath,
  };
}
