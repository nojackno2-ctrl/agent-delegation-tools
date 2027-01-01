import { AgentName, AgentQuotaReport } from '../../core/types.js';
import { DEFAULT_MODELS } from '../../core/defaults.js';
import { getCodexQuota } from './codex-quota.js';
import { getClaudeQuota } from './claude-quota.js';
import { getAgyQuota } from './agy-quota.js';

export interface ProviderHealth {
  agent: AgentName;
  available: boolean;
  minRemainingPercent: number;
  report: AgentQuotaReport;
}

interface QuotaCacheEntry {
  report: AgentQuotaReport;
  timestamp: number;
}

const quotaCache = new Map<AgentName, QuotaCacheEntry>();
const inFlightQueries = new Map<AgentName, Promise<AgentQuotaReport>>();
const cacheEpochs = new Map<AgentName, number>();
const DEFAULT_QUOTA_CACHE_TTL_MS = 10_000; // 10 seconds

function bumpEpoch(agent: AgentName): number {
  const next = (cacheEpochs.get(agent) ?? 0) + 1;
  cacheEpochs.set(agent, next);
  return next;
}

export function clearQuotaCache(): void {
  quotaCache.clear();
  inFlightQueries.clear();
  for (const agent of ['codex', 'claude', 'agy'] as AgentName[]) {
    bumpEpoch(agent);
  }
}

function markProviderState(
  agent: AgentName,
  availability: 'depleted' | 'unavailable' | 'logged_out',
  message: string
): void {
  bumpEpoch(agent);
  const now = Date.now();
  const existing = quotaCache.get(agent);
  if (existing) {
    existing.report.availability = availability;
    existing.report.message = message;
    if (existing.report.windows) {
      for (const w of existing.report.windows) {
        w.remainingPercent = 0;
        w.usedPercent = 100;
      }
    }
    existing.timestamp = now;
  } else {
    quotaCache.set(agent, {
      report: {
        agent,
        availability,
        observedAt: new Date(now).toISOString(),
        message,
        windows: [{ name: agent, remainingPercent: 0, usedPercent: 100 }],
      },
      timestamp: now,
    });
  }
}

export type AgyQuotaPool = 'Gemini' | 'Claude / GPT';

export function agyQuotaPool(model?: string): AgyQuotaPool | null {
  if (!model) return null;
  if (/claude|opus|sonnet|gpt/i.test(model)) return 'Claude / GPT';
  if (/gemini|helium|neon|carbon|argon|hydrogen|orchestrator|flash|pro/i.test(model)) return 'Gemini';
  return null;
}

function filterAgyPoolWindows<T extends { name: string }>(windows: T[], pool: AgyQuotaPool): T[] {
  const marker = `(${pool})`;
  return windows.filter((w) => w.name.includes(marker));
}

export function markProviderDepleted(agent: AgentName, agyModel?: string): void {
  if (agent === 'agy') {
    const pool = agyQuotaPool(agyModel);
    if (pool) {
      const existing = quotaCache.get(agent);
      if (!existing) {
        bumpEpoch(agent);
        return;
      }
      if (existing.report.availability === 'available' && existing.report.windows) {
        const matching = filterAgyPoolWindows(existing.report.windows, pool);
        if (matching.length > 0) {
          bumpEpoch(agent);
          for (const w of matching) {
            w.remainingPercent = 0;
            w.usedPercent = 100;
          }
          existing.timestamp = Date.now();
          if (existing.report.windows.every((w) => w.remainingPercent === 0)) {
            existing.report.availability = 'depleted';
          }
          existing.report.message = `AGY ${pool} quota limit reached during execution.`;
          return;
        }
      }
    }
  }
  markProviderState(agent, 'depleted', 'Provider quota limit reached during execution.');
}

export function markProviderUnavailable(
  agent: AgentName,
  availability: 'unavailable' | 'logged_out' = 'unavailable',
  message = 'Provider configuration or authentication error.'
): void {
  markProviderState(agent, availability, message);
}

export interface QuotaQueryOptions {
  timeoutSec?: number;
  codexPath?: string;
  workDir?: string;
  bypassCache?: boolean;
  ttlMs?: number;
  agyModel?: string;
}

export async function getAgentQuota(
  agent: AgentName,
  options?: QuotaQueryOptions
): Promise<AgentQuotaReport> {
  const ttl = options?.ttlMs ?? DEFAULT_QUOTA_CACHE_TTL_MS;
  const bypass = options?.bypassCache === true;

  if (!bypass) {
    const cached = quotaCache.get(agent);
    if (cached && Date.now() - cached.timestamp < ttl) {
      return cached.report;
    }
    const inflight = inFlightQueries.get(agent);
    if (inflight) {
      return await inflight;
    }
  }

  const startEpoch = cacheEpochs.get(agent) ?? 0;
  const queryPromise = (async () => {
    let report: AgentQuotaReport;
    switch (agent) {
      case 'codex':
        report = await getCodexQuota({
          codexPath: options?.codexPath,
          timeoutSec: options?.timeoutSec,
          workDir: options?.workDir,
        });
        break;
      case 'claude':
        report = await getClaudeQuota({ timeoutSec: options?.timeoutSec });
        break;
      case 'agy':
        report = await getAgyQuota({ timeoutSec: options?.timeoutSec });
        break;
      default:
        throw new Error(`Unsupported agent: ${agent}`);
    }

    if ((cacheEpochs.get(agent) ?? 0) === startEpoch) {
      quotaCache.set(agent, { report, timestamp: Date.now() });
    }
    return report;
  })();

  if (!bypass) {
    inFlightQueries.set(agent, queryPromise);
  }

  try {
    return await queryPromise;
  } finally {
    if (inFlightQueries.get(agent) === queryPromise) {
      inFlightQueries.delete(agent);
    }
  }
}

export async function getAllQuotas(options?: QuotaQueryOptions): Promise<AgentQuotaReport[]> {
  return await Promise.all([
    getAgentQuota('codex', options),
    getAgentQuota('agy', options),
    getAgentQuota('claude', options),
  ]);
}

export function evaluateProviderHealth(report: AgentQuotaReport, agyModel?: string): ProviderHealth {
  if (report.availability !== 'available' || !report.windows || report.windows.length === 0) {
    return {
      agent: report.agent,
      available: false,
      minRemainingPercent: 0,
      report,
    };
  }

  let windows = report.windows;
  if (report.agent === 'agy' && agyModel) {
    const pool = agyQuotaPool(agyModel);
    if (pool) {
      const matching = filterAgyPoolWindows(report.windows, pool);
      if (matching.length > 0) {
        windows = matching;
      }
    }
  }

  let minRemaining = 100;
  for (const win of windows) {
    if (win.remainingPercent < minRemaining) {
      minRemaining = win.remainingPercent;
    }
  }

  return {
    agent: report.agent,
    available: minRemaining > 10,
    minRemainingPercent: minRemaining,
    report,
  };
}

const MAX_WORKERS: Record<AgentName, number> = { codex: 6, agy: 6, claude: 12 };

/** How many tasks each provider can take at once, from its tightest quota window. */
export function recommendWorkerSlots(reports: AgentQuotaReport[], host: AgentName): Record<AgentName, number> {
  const slots: Record<AgentName, number> = { codex: 0, agy: 0, claude: 0 };
  for (const report of reports) {
    const max = MAX_WORKERS[report.agent];
    const health = evaluateProviderHealth(report, DEFAULT_MODELS.agy.model);
    const isHost = report.agent === host;
    if (isHost && report.availability !== 'available' && report.availability !== 'depleted') {
      // The host is running this very request, so an unreadable quota is not an outage.
      slots[report.agent] = max;
      continue;
    }
    const left = health.minRemainingPercent;
    if (isHost ? left <= 20 : !health.available) continue;
    slots[report.agent] = left >= 50 ? max : left >= 25 ? Math.round((max * 2) / 3) : Math.round(max / 3);
  }
  // The host's last 20% is kept for the parent conversation, unless nobody else can work.
  const hostReport = reports.find((report) => report.agent === host);
  if (hostReport && !Object.values(slots).some(Boolean) && evaluateProviderHealth(hostReport).minRemainingPercent > 0) {
    slots[host] = Math.round(MAX_WORKERS[host] / 3);
  }
  return slots;
}

export async function getDynamicQuotaHealth(
  options?: QuotaQueryOptions
): Promise<Record<AgentName, ProviderHealth>> {
  const reports = await getAllQuotas(options);
  const result: Partial<Record<AgentName, ProviderHealth>> = {};

  for (const report of reports) {
    result[report.agent] = evaluateProviderHealth(report, options?.agyModel);
  }

  return result as Record<AgentName, ProviderHealth>;
}
