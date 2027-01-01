import { AgentName, SandboxMode, TaskType } from './types.js';

/**
 * Project-wide delegation policy.
 *
 * The parent agent is expected to push work OUT to the external CLIs instead of
 * spending its own Claude context/quota on subagents, so every default here is
 * tuned for "delegate first, write-capable, never block on a prompt".
 */

/** Default model + reasoning effort per backend. Overridable per call. */
export const DEFAULT_MODELS = {
  agy: { model: 'gemini-helium', effort: 'low' },
  codex: { model: 'gpt-6.1-terra', effort: 'low' },
  claude: { model: 'claude-sonnet-5-5', effort: 'low' },
} as const satisfies Record<AgentName, { model: string; effort: string }>;

export const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/**
 * Model + reasoning effort per task difficulty, so simple work never runs on a
 * strong model or at a high effort. DEFAULT_MODELS applies when none is given.
 */
export const DIFFICULTY_MODELS = {
  easy: {
    agy: { model: 'gemini-helium', effort: 'low' },
    codex: { model: 'gpt-6-luna', effort: 'low' },
    claude: { model: 'claude-haiku-5-5', effort: 'low' },
  },
  normal: {
    agy: { model: 'gemini-helium', effort: 'medium' },
    codex: { model: 'gpt-6.1-terra', effort: 'low' },
    claude: { model: 'claude-sonnet-5-5', effort: 'low' },
  },
  hard: {
    agy: { model: 'gemini-4-neon', effort: 'high' },
    codex: { model: 'gpt-6.1-terra', effort: 'high' },
    claude: { model: 'claude-sonnet-5-5', effort: 'high' },
  },
  expert: {
    agy: { model: 'gemini-4-carbon', effort: 'high' },
    codex: { model: 'gpt-6.2-sol', effort: 'high' },
    claude: { model: 'claude-opus-5-5', effort: 'high' },
  },
} as const satisfies Record<Difficulty, Record<AgentName, { model: string; effort: string }>>;

/**
 * Official API list prices, USD per 1M tokens (standard tier), checked 2027-01-01.
 * The CLIs bill a subscription, so these only show how costly models are
 * relative to each other. Sources are listed in README.md.
 */
export const MODEL_RATES: Record<string, { input: number; cached: number; output: number }> = {
  'gemini-helium': { input: 1.5, cached: 0.075, output: 7.5 },
  'gemini-4-neon': { input: 3, cached: 0.15, output: 15 },
  'gemini-4-carbon': { input: 4, cached: 0.2, output: 20 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, output: 0.5 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, output: 5 },
  'gpt-6.2-sol': { input: 2, cached: 0.1, output: 10 },
  // Prompts over 100k tokens cost five times as much.
  'claude-haiku-5-5': { input: 0.1, cached: 0.01, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, cached: 0.1, output: 10 },
  'claude-opus-5-5': { input: 4, cached: 0.2, output: 20 },
};

/** One line per difficulty for prompts: who runs it, at what effort and price. */
export function describeDifficulty(level: Difficulty): string {
  return (['agy', 'codex', 'claude'] as const)
    .map((agent) => {
      const { model, effort } = DIFFICULTY_MODELS[level][agent];
      const rate = MODEL_RATES[model];
      return `${model} ${effort} ($${rate.input}/$${rate.output})`;
    })
    .join(', ');
}

/**
 * Strongest callable model + reasoning effort per backend for Advisor Mode.
 * Used by consult_advisor / advisor.ps1 so a cheaper executor in any host
 * (Claude, AGY, or Codex) can consult the top-tier model of any provider.
 */
export const ADVISOR_MODELS = {
  agy: { model: 'gemini-4-neon', effort: 'xhigh' },
  codex: { model: 'gpt-6.3-astra', effort: 'max' },
  claude: { model: 'claude-opus-5-5', effort: 'max' },
} as const satisfies Record<AgentName, { model: string; effort: string }>;

/**
 * Delegated subagents are automation, not interactive sessions: a permission
 * prompt in a headless child is a hang, not a safety net. Work is bounded by
 * `work_dir` instead.
 */
export const DEFAULT_SANDBOX: SandboxMode = 'workspace-write';

/**
 * Host agent running this MCP server, read from DELEGATION_HOST.
 * Defaults to 'claude' for backward compatibility.
 */
export function getHostAgent(env: NodeJS.ProcessEnv = process.env): AgentName {
  const raw = env.DELEGATION_HOST?.trim().toLowerCase();
  if (raw === 'agy' || raw === 'codex' || raw === 'claude') {
    return raw;
  }
  return 'claude';
}

/**
 * External CLI backends (the two providers that do NOT share the host's own
 * subscription quota).
 */
export function getExternalAgents(host: AgentName = getHostAgent()): AgentName[] {
  switch (host) {
    case 'agy':
      return ['codex', 'claude'];
    case 'codex':
      return ['agy', 'claude'];
    case 'claude':
    default:
      return ['agy', 'codex'];
  }
}

/**
 * Auto-routing preference for Claude hosts (kept for backward compatibility).
 */
export const EXTERNAL_AGENTS: AgentName[] = ['agy', 'codex'];

/** True when the backend is one of the two external (non-host-quota) CLIs. */
export function isExternalAgent(agent: AgentName, host: AgentName = getHostAgent()): boolean {
  return getExternalAgents(host).includes(agent);
}

/** Default primary agent for a task_type given the active host agent. */
export function defaultAgentForTaskType(taskType: TaskType, host: AgentName = getHostAgent()): AgentName {
  switch (host) {
    case 'agy':
      switch (taskType) {
        case 'implementation':
        case 'scaffolding':
          return 'codex';
        case 'review':
        case 'analysis':
        default:
          return 'claude';
      }
    case 'codex':
      switch (taskType) {
        case 'analysis':
        case 'scaffolding':
          return 'agy';
        case 'implementation':
        case 'review':
        default:
          return 'claude';
      }
    case 'claude':
    default:
      switch (taskType) {
        case 'implementation':
        case 'review':
          return 'codex';
        case 'analysis':
        case 'scaffolding':
        default:
          return 'agy';
      }
  }
}

/** Sandboxes that imply the subagent may create/modify files. */
export function isWriteSandbox(sandbox: SandboxMode | undefined): boolean {
  return sandbox === 'workspace-write' || sandbox === 'danger-full-access';
}
