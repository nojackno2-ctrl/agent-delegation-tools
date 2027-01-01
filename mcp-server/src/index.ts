import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobRegistry } from './services/jobs/job-registry.js';
import { createProgressReporter } from './tools/execution.js';
import { getJobStatusSchema, getJobResultSchema, cancelJobSchema, handleGetJobStatus, handleGetJobResult, handleCancelJob } from './tools/jobs.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { normalizeToolArguments, relaxAdvertisedSchema } from './utils/normalize-arguments.js';
import { DEFAULT_MODELS, ADVISOR_MODELS, DIFFICULTIES, describeDifficulty, getHostAgent, getExternalAgents } from './core/defaults.js';
import { AgentName } from './core/types.js';
import {
  configureAdvisorSchema,
  consultAdvisorSchema,
  handleConfigureAdvisor,
  handleConsultAdvisor,
} from './tools/advisor.js';

import {
  getAgentQuotasSchema,
  handleGetAgentQuotas,
} from './tools/quota.js';
import {
  delegateTaskSchema,
  handleDelegateTask,
  delegateParallelSchema,
  handleDelegateParallel,
} from './tools/delegate.js';
import {
  invokeAgySchema,
  handleInvokeAgy,
  invokeCodexSchema,
  handleInvokeCodex,
  invokeClaudeSchema,
  handleInvokeClaude,
} from './tools/invokers.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SERVER_VERSION: string = pkg.version || '1.1.0';

/**
 * Sent to the host agent on connect. This is the contract that makes the parent
 * a dispatcher rather than a worker.
 */
export function buildDelegationPolicy(hostAgent: AgentName = getHostAgent()): string {
  const [ext1, ext2] = getExternalAgents(hostAgent);
  const hostLabel =
    hostAgent === 'agy' ? 'Antigravity (AGY)' : hostAgent === 'codex' ? 'Codex' : 'Claude';

  const orchestratorRule =
    hostAgent === 'agy'
      ? `
9. AGY Orchestrator Mode (Plan + Execute):
    - Plan phase (read-only): Use consult_advisor (readOnlyHint=true; defaults to Codex ${ADVISOR_MODELS.codex.model} ${ADVISOR_MODELS.codex.effort} or Claude ${ADVISOR_MODELS.claude.model} ${ADVISOR_MODELS.claude.effort}) or delegate_task(sandbox="read-only", agent="codex"|"claude") for cross-provider architecture advice, second opinions, or codebase analysis without modifying files. Write execution plans that explicitly assign implementation, review, or parallel steps to Codex (delegate_task / invoke_codex) and Claude (delegate_task / invoke_claude) when appropriate.
    - Execute phase (write-capable): Carry out delegated steps via delegate_task, delegate_parallel, invoke_codex, invoke_claude, and consult_advisor (polling get_job_result for async jobs), then verify diffs and tests before handing back [plan review].`
      : '';

  // Kept near the top: Claude Code truncates long server instructions.
  const workflowRule =
    hostAgent === 'claude'
      ? `Workflow / Ultracode scripts: standing user preference, no reminder needed.
Run many tasks at once and never leave agy / codex idle while they have quota.
Split the work into independent tasks and dispatch them in parallel with the ext()
helper supplied at session start: a free codex or agy (through agentType
'external-worker') gets the next task first, Claude subagents take the rest; the
number per provider follows live quota, model and effort follow difficulty. Inside Workflow this overrides rules 1-2.

`
      : '';

  return `Delegation-first policy for this workspace (active host: ${hostLabel}).

${workflowRule}The parent agent is a dispatcher. Real work belongs to the three subscription
CLIs behind these tools:

  - agy    -> Google Antigravity, ${DEFAULT_MODELS.agy.model}, effort ${DEFAULT_MODELS.agy.effort} (default)
  - codex  -> OpenAI Codex CLI, ${DEFAULT_MODELS.codex.model}, effort ${DEFAULT_MODELS.codex.effort} (default)
  - claude -> Claude CLI, ${DEFAULT_MODELS.claude.model}, effort ${DEFAULT_MODELS.claude.effort} (default)

Model and effort are assigned automatically from difficulty: judge every task
yourself (never ask the user) and pass the lowest level that fits. No strong model
or high effort for simple work; redo one level up after a result fails verification.
API price per 1M input/output tokens in brackets:
${DIFFICULTIES.map((level) => `  - ${level}: ${describeDifficulty(level)}`).join('\n')}

Rules:
1. Delegate instead of doing it yourself. Multi-file implementation, refactors,
   scaffolding, bulk edits, whole-codebase reading, test writing, and research
   sweeps go through delegate_task / delegate_parallel. Prefer external CLIs over
   in-host subagents for work an external CLI can do.
2. Prefer the external CLIs (${ext1}, ${ext2}). The ${hostAgent} backend spends
   the SAME subscription quota as the parent (${hostLabel}) host, so it offloads
   context but not quota; auto-routing never picks ${hostAgent}. Reach for ${hostAgent}
   only when explicitly asked or when ${ext1} and ${ext2} are both depleted.
3. Let quota drive routing. balance_quota is on by default: the primary CLI's
   live quota is read before dispatch (10s cache). If it is depleted or fails,
   the other CLIs are read and the task fails over automatically. Call
   get_agent_quotas when the user asks about remaining usage.
4. Subagents run with workspace-write by default, allowing delegated agents to
   read and modify files under work_dir without interactive permission prompts.
   Use read-only when the task is analysis-only. Sandbox reality: only Codex
   enforces an OS sandbox for workspace-write; AGY and Claude CLI write modes
   skip permission prompts and are NOT confined to work_dir.
5. Always pass work_dir (absolute path) so the subagent lands in the right repo.
6. Batch independent units through delegate_parallel; it spreads them round-robin
   across the external CLIs (${ext1}, ${ext2}) with per-task quota failover.
7. Async flow & completion contract: delegate_task and delegate_parallel default
   to async=true, returning a job_id immediately. Issue one get_job_result poll
   per job at a time, using wait_sec=50 for long jobs. Running responses show
   idleSec, lastLine, and current round; no need to read logs or sleep.
   For write-capable implementation/scaffolding tasks, delegate_* appends a
   completion contract (DELEGATION_STATUS: complete|partial|blocked), strips that
   line, and auto-continues partial exit-0 runs on the same agent up to
   max_continuations times (default 3, env AGENT_DELEGATION_MAX_CONTINUATIONS;
   0 disables continuation). When Codex runs these tasks with codex_ephemeral
   unset (or false), it uses Codex Goal Mode (persistent thread, create_goal /
   update_goal instructions, codex exec resume <session-id> for continuations
   with the same ASCII junction cwd, and at most one resume if the status line is
   missing; falls back to fresh hand-off if resume fails before work). Explicit
   codex_ephemeral=true restores ephemeral mode without goal text. timeout_sec is
   a total budget across rounds. Final responses include completion and rounds;
   partial/blocked exit-0 jobs end with terminal status "incomplete" (exitCode
   remains 0). Read-only/analysis/review and invoke_* runs never add the
   contract, goal text, or auto-continue (invoke_codex keeps ephemeral=true default).
   Results are capped; use task_index for one task and refetch=true to retrieve
   a recently returned result again. invoke_* defaults to async=false for
   synchronous raw runs; pass async=true for longer tasks. get_job_status lists
   jobs, and cancel_job aborts running tasks. Finished results survive server
   restarts on disk for 7 days; running jobs do not.
   同步呼叫可用 async=false；長任務先派工，再輪詢 get_job_result，避免主機逾時。
8. Advisor Mode (cross-provider top-tier consultation): when working with a cheaper
    executor model and hitting a hard bug, architectural decision, or design impasse,
    consult a top-tier Advisor model in read-only mode via consult_advisor without
    handing off file edits. Works across Claude, AGY, and Codex hosts (including
    AGY consulting Codex or Claude, and Claude consulting AGY or Codex). Strongest callable defaults:
      - agy    -> ${ADVISOR_MODELS.agy.model} (effort ${ADVISOR_MODELS.agy.effort})
      - codex  -> ${ADVISOR_MODELS.codex.model} (effort ${ADVISOR_MODELS.codex.effort})
      - claude -> ${ADVISOR_MODELS.claude.model} (effort ${ADVISOR_MODELS.claude.effort})
    Use configure_advisor to inspect or pin the session's active advisor provider
    (auto|agy|codex|claude). consult_advisor defaults to async=true; poll get_job_result.${orchestratorRule}`;
}

// Helper to convert Zod schema to clean JSON Schema for MCP tools
function toToolSchema(name: string, zodSchema: any) {
  // Simple JSON schema conversion for tool input
  const jsonSchema = zodToJsonSchema(zodSchema, { target: 'openApi3' }) as any;
  return relaxAdvertisedSchema(name, {
    type: 'object',
    properties: jsonSchema.properties || {},
    required: jsonSchema.required || [],
  });
}

async function main() {
  const hostAgent = getHostAgent();
  const [ext1, ext2] = getExternalAgents(hostAgent);
  const server = new Server(
    {
      name: 'agent-delegation-mcp-server',
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
      instructions: buildDelegationPolicy(hostAgent),
    }
  );

  // Register tools list
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: 'get_job_status',
          description: 'Get brief job status; omit job_id to list retained jobs.',
          inputSchema: toToolSchema('get_job_status', getJobStatusSchema),
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        {
          name: 'get_job_result',
          description: 'Wait up to wait_sec (default 25, max 50) for a job; returns progress (including current round) while running and the result (including completion and rounds) when finished (terminal statuses: succeeded, incomplete, failed, timed_out, cancelled, interrupted). Issue one poll per job at a time. Use task_index for one parallel task and refetch=true to retrieve a recent result again.',
          inputSchema: toToolSchema('get_job_result', getJobResultSchema),
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        {
          name: 'cancel_job',
          description: 'Abort a running job and terminate its child process tree.',
          inputSchema: toToolSchema('cancel_job', cancelJobSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'get_agent_quotas',
          description:
            'Read live 7-day subscription quotas, shorter rate-limit windows, and login state for all three CLIs (Antigravity, Codex, Claude) without starting a model turn. AGY uses the official /usage slash command. 10-second cache.',
          inputSchema: toToolSchema('get_agent_quotas', getAgentQuotasSchema),
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        {
          name: 'delegate_task',
          description:
            `Defaults to async=true: returns job_id; poll get_job_result for completion. PREFERRED way to get work done: hand a task to an external subagent CLI instead of doing it in the parent agent. Auto-routes by task type and live quota (agy = ${DEFAULT_MODELS.agy.model} ${DEFAULT_MODELS.agy.effort}, codex = ${DEFAULT_MODELS.codex.model} ${DEFAULT_MODELS.codex.effort}), fails over when a provider is depleted, and runs write-capable by default so the subagent edits files under work_dir without any approval prompt. For write-capable implementation/scaffolding runs, appends a completion contract, parses/strips DELEGATION_STATUS, auto-continues partial exit-0 runs up to max_continuations (default 3, total timeout_sec budget), reports completion and rounds, and marks partial/blocked exit-0 jobs as status "incomplete". On Codex (unless codex_ephemeral=true), uses Goal Mode (persistent thread, create_goal/update_goal instructions, exec resume for continuations, and up to one resume on missing status).`,
          inputSchema: toToolSchema('delegate_task', delegateTaskSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'delegate_parallel',
          description:
            'Defaults to async=true: returns job_id; poll get_job_result for completion. Run a batch of independent tasks concurrently, spread round-robin across the external CLIs with quota-aware failover. Use for multi-component builds, per-file refactors, and fan-out research. Write-capable implementation/scaffolding tasks apply the completion contract, auto-continue partial exit-0 runs up to max_continuations per task (total timeout_sec budget per task), report per-task completion and rounds, and mark the batch status "incomplete" when any task ends partial or blocked with exit 0. On Codex (unless codex_ephemeral=true), uses Goal Mode (persistent thread, exec resume, and up to one resume on missing status).',
          inputSchema: toToolSchema('delegate_parallel', delegateParallelSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'invoke_agy',
          description:
            `Defaults to synchronous; set async=true for long work and poll get_job_result. Directly invoke the Google Antigravity (AGY) CLI subagent (raw single run: no completion contract or auto-continue). Defaults: ${DEFAULT_MODELS.agy.model}, effort ${DEFAULT_MODELS.agy.effort}, accept-edits mode with permission prompts skipped.${hostAgent === 'agy' ? ` Last resort: it spends the same subscription quota as the parent agent, so prefer ${ext1} / ${ext2}.` : ''}`,
          inputSchema: toToolSchema('invoke_agy', invokeAgySchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'invoke_codex',
          description:
            `Defaults to synchronous; set async=true for long work and poll get_job_result. Directly invoke the OpenAI Codex CLI subagent (raw single run: no completion contract or auto-continue). Defaults: ${DEFAULT_MODELS.codex.model}, effort ${DEFAULT_MODELS.codex.effort}, workspace-write sandbox with approvals auto-handled. Handles non-ASCII Windows paths via junction aliases.${hostAgent === 'codex' ? ` Last resort: it spends the same subscription quota as the parent agent, so prefer ${ext1} / ${ext2}.` : ''}`,
          inputSchema: toToolSchema('invoke_codex', invokeCodexSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'invoke_claude',
          description:
            `Defaults to synchronous; set async=true for long work and poll get_job_result. Directly invoke the Anthropic Claude CLI subagent (raw single run: no completion contract or auto-continue; ${DEFAULT_MODELS.claude.model}, effort ${DEFAULT_MODELS.claude.effort}) with token-isolated context (--safe-mode) and session resume.${hostAgent === 'claude' ? ` Last resort: it spends the same subscription quota as the parent agent, so prefer invoke_agy / invoke_codex.` : ''}`,
          inputSchema: toToolSchema('invoke_claude', invokeClaudeSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
        {
          name: 'consult_advisor',
          description:
            `Advisor Mode (read-only cross-provider consultation). Defaults to async=true: returns job_id; poll get_job_result. Consult the strongest callable model of AGY (${ADVISOR_MODELS.agy.model} ${ADVISOR_MODELS.agy.effort}), Codex (${ADVISOR_MODELS.codex.model} ${ADVISOR_MODELS.codex.effort}), or Claude (${ADVISOR_MODELS.claude.model} ${ADVISOR_MODELS.claude.effort}) when a cheaper executor hits a hard bug, architecture decision, or design tradeoff. Never modifies files.`,
          inputSchema: toToolSchema('consult_advisor', consultAdvisorSchema),
          annotations: { readOnlyHint: true, destructiveHint: false },
        },
        {
          name: 'configure_advisor',
          description:
            `View or set the active session Advisor provider/model/effort used by consult_advisor (auto|agy|codex|claude). Call with no arguments to inspect current settings and each provider's strongest default advisor model.`,
          inputSchema: toToolSchema('configure_advisor', configureAdvisorSchema),
          annotations: { readOnlyHint: false, destructiveHint: false },
        },
      ],
    };
  });

  // Register tool execution handler
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: rawArgs = {} } = request.params;
    const args = normalizeToolArguments(name, rawArgs);

    const reporter = createProgressReporter(request.params._meta?.progressToken, notification => extra.sendNotification(notification), name);
    const context = { signal: extra.signal, onProgress: reporter.onProgress };
    try {
      switch (name) {
        case 'get_job_status': return handleGetJobStatus(getJobStatusSchema.parse(args));
        case 'get_job_result': return await handleGetJobResult(getJobResultSchema.parse(args));
        case 'cancel_job': return await handleCancelJob(cancelJobSchema.parse(args));
        case 'get_agent_quotas': {
          const parsed = getAgentQuotasSchema.parse(args);
          return await handleGetAgentQuotas(parsed);
        }
        case 'delegate_task': {
          const parsed = delegateTaskSchema.parse(args);
          return await handleDelegateTask(parsed, context);
        }
        case 'delegate_parallel': {
          const parsed = delegateParallelSchema.parse(args);
          return await handleDelegateParallel(parsed, context);
        }
        case 'invoke_agy': {
          const parsed = invokeAgySchema.parse(args);
          return await handleInvokeAgy(parsed, context);
        }
        case 'invoke_codex': {
          const parsed = invokeCodexSchema.parse(args);
          return await handleInvokeCodex(parsed, context);
        }
        case 'invoke_claude': {
          const parsed = invokeClaudeSchema.parse(args);
          return await handleInvokeClaude(parsed, context);
        }
        case 'consult_advisor': {
          const parsed = consultAdvisorSchema.parse(args);
          return await handleConsultAdvisor(parsed, context);
        }
        case 'configure_advisor': {
          const parsed = configureAdvisorSchema.parse(args);
          return handleConfigureAdvisor(parsed);
        }
        default:
          throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
      }
    } catch (error: any) {
      if (error instanceof McpError) {
        throw error;
      }
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Tool execution failed (${name}): ${error?.message || String(error)}`,
          },
        ],
      };
    } finally {
      reporter.stop();
    }
  });

  const transport = new StdioServerTransport();
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await jobRegistry.abortAll();
    await server.close();
  };
  process.stdin.once('end', () => { void shutdown(); });
  process.stdin.once('close', () => { void shutdown(); });
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
  await server.connect(transport);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Fatal MCP Server error:', err);
    process.exit(1);
  });
}
