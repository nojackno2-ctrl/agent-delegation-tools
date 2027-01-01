---
name: agent-delegation-tools
description: Autonomous ambient subagent delegation and quota-aware load balancing across Antigravity CLI (AGY), Codex CLI, and Claude CLI on Windows. In Codex, discover and prefer the host agent_delegation MCP tools before PowerShell wrappers. Use actively for coding, multi-file implementation, research, testing, parallel batches, or quota management.
---

# Agent Delegation Tools

An always-on, passive subagent delegation and load-balancing framework on Windows. The parent agent acts as the coordinator/architect and autonomously delegates bounded tasks—especially heavy coding, file editing, multi-file refactoring, independent subtasks, research, and parallel execution—to Antigravity CLI, Codex CLI, or Claude CLI children with write permissions enabled. Only Codex enforces an OS workspace sandbox; AGY and Claude write modes skip prompts without filesystem confinement to work_dir.

## Core Behavioral Principles

1. **Passive / Ambient Delegation**:
   Do not wait for the user to explicitly request delegation or subagent creation. Whenever a task involves implementing features, editing code, multi-file refactoring, writing tests, exploring unfamiliar codebases, or executing independent subtasks, proactively partition the task and delegate execution to subagents.

2. **Live Quota-Aware Load Balancing**:
   Always inspect live subscription usage (`status.ps1 -Agent all -Json` or `delegate.ps1 -BalanceQuota`) before assigning work. If a provider's remaining quota is low (<= 10%), exhausted (0%), or unavailable (e.g. rate-limited HTTP 429), dynamically route the task to a healthy provider with abundant quota (e.g. AGY Gemini / Claude / GPT models) and configure healthy fallback providers. Never repeatedly push work to an exhausted CLI.

3. **Proactive Workspace Write Permissions**:
   When delegating coding, bug fixes, refactoring, or implementation tasks, grant full workspace write permissions (`workspace-write` / `accept-edits` with `-SkipPermissions` / `-AgySkipPermissions`) so subagents can directly modify files without being blocked on read-only constraints or terminal approval prompts.

4. **Parent Coordination & Verification**:
   The parent agent remains responsible for defining clear task bounds, setting child models/effort, reviewing git status and diffs after subagents complete, running verification/tests, and presenting synthesized results.

5. **External CLIs Carry the Load (Host-Aware via `DELEGATION_HOST`)**:
   The MCP server sets `DELEGATION_HOST` per host (`agy`, `codex`, or `claude`). Auto-routing (`delegate_task`, `delegate_parallel`, `consult_advisor`) always prefers the two external CLIs that do not share the parent host's subscription quota:
   - **Antigravity (AGY) host (`DELEGATION_HOST=agy`)**, including **AGY Orchestrator mode**: routes across **Codex** (`implementation`, `scaffolding`) and **Claude** (`review`, `analysis`); uses `agy` only when explicitly named or when both Codex and Claude are depleted.
   - **Codex host (`DELEGATION_HOST=codex`)**: routes across **AGY** (`analysis`, `scaffolding`) and **Claude** (`implementation`, `review`).
   - **Claude host (`DELEGATION_HOST=claude`, default)**: routes across **AGY** (`analysis`, `scaffolding`) and **Codex** (`implementation`, `review`); uses `claude` only when explicitly named or when AGY and Codex are both depleted.

### AGY Orchestrator Mode (Plan + Execute)

When running inside Antigravity's Orchestrator mode (`DELEGATION_HOST=agy`), both the **Plan** and **Execute** phases can leverage Codex and Claude through `agent-delegation`:

- **Plan phase (read-only)**: Call `consult_advisor` (`readOnlyHint=true`; defaults to Codex `gpt-6.3-astra` `max` or Claude `claude-opus-5-5` `max`) or `delegate_task(sandbox="read-only", agent="codex"|"claude")` for cross-provider architecture advice, second opinions, or codebase analysis without modifying files. Write execution plans that explicitly assign implementation, review, or parallel steps to Codex (`delegate_task` / `invoke_codex`) and Claude (`delegate_task` / `invoke_claude`) when appropriate.
- **Execute phase (write-capable)**: Carry out delegated steps via `delegate_task`, `delegate_parallel`, `invoke_codex`, `invoke_claude`, and `consult_advisor` (polling `get_job_result` for async jobs), then verify diffs and tests before handing back `[plan review]`.

## Default child models

Model and effort follow the task's difficulty. Judge it yourself for every task, never ask the user, and pass the lowest level that fits as `difficulty` (`-Difficulty` in PowerShell); go one level up only after a result failed verification. API price per 1M input/output tokens in brackets, for comparing cost only:

| Difficulty | Use for | AGY | Codex | Claude |
|---|---|---|---|---|
| `easy` | mechanical or single-spot work, lookups, formatting, translation | `gemini-helium` low ($1.5/$7.5) | `gpt-6-luna` low ($0.1/$0.5) | `claude-haiku-5-5` low ($0.1/$0.5) |
| `normal` | a clear feature, fix or test in a few files | `gemini-helium` medium ($1.5/$7.5) | `gpt-6.1-terra` low ($1/$5) | `claude-sonnet-5-5` low ($2/$10) |
| `hard` | cross-file changes, tricky debugging, careful review | `gemini-4-neon` high ($3/$15) | `gpt-6.1-terra` high ($1/$5) | `claude-sonnet-5-5` high ($2/$10) |
| `expert` | architecture, concurrency, security, or a hard attempt that already failed | `gemini-4-carbon` high ($4/$20) | `gpt-6.2-sol` high ($2/$10) | `claude-opus-5-5` high ($4/$20) |

Without a difficulty, these defaults apply:

| Backend | Model | Effort |
|---|---|---|
| Antigravity (AGY) | `gemini-helium` | `low` |
| Codex CLI | `gpt-6.1-terra` | `low` |
| Claude CLI | `claude-sonnet-5-5` | `low` |

### Advisor Mode (strongest callable models, read-only consultation)

When working with a cheaper executor model in Claude, AGY, or Codex and hitting a hard bug, architecture decision, or design impasse, use **Advisor Mode** (`consult_advisor` / `configure_advisor`, or `advisor.ps1` in PowerShell) to consult any provider's strongest callable model in **read-only** mode without handing off file edits:

| Advisor Backend | Model | Effort |
|---|---|---|
| Antigravity (AGY) | `gemini-4-neon` | `xhigh` |
| Codex CLI | `gpt-6.3-astra` | `max` |
| Claude CLI | `claude-opus-5-5` | `max` |

Call `configure_advisor` to inspect or pin the session's active advisor (`auto|agy|codex|claude`), and `consult_advisor` (defaults `async=true`) to ask a question with optional `context`. In PowerShell:

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'advisor.ps1') `
    -Advisor codex -WorkDir 'C:\path\to\project' -BalanceQuota `
    -Question 'Why does the reconnect loop race with shutdown?' -Context 'Tried moving the lock...'
```

The `agent-delegation` MCP server applies these same defaults automatically, so `delegate_task` / `invoke_*` calls need no model arguments. Prefer the MCP tools when they are connected; the PowerShell wrappers below are the fallback path.

## MCP-First Discovery & Tool Routing

1. **Early MCP Discovery**: In Codex and other MCP-enabled environments, first search deferred/lazy tools for all 11 tools: `get_agent_quotas`, `delegate_task`, `delegate_parallel`, `invoke_agy`, `invoke_codex`, `invoke_claude`, `consult_advisor`, `configure_advisor`, `get_job_status`, `get_job_result`, `cancel_job` (including `ALL_TOOLS` / tool search when available).
2. **Single Canonical Namespace**: Use exactly one connected `agent_delegation` namespace (`[mcp_servers.agent_delegation]`). Never mix or duplicate with legacy hyphenated aliases.
3. **PowerShell Wrapper Fallback**: Only fall back to invoking the PowerShell wrappers (`delegate.ps1`, `status.ps1`, etc.) after tool search conclusively proves no host MCP server is connected.
4. **Codex Sandbox Diagnostic Warning**: Running `codex mcp list` inside `CodexSandboxOffline` reads the sandbox home (`~/.codex/config.toml` inside the sandbox environment) and cannot diagnose or inspect the parent Desktop host registry. Host MCP tools are bridged from the parent host environment; do not mistake sandbox CLI output for host MCP disconnection.

## Async MCP jobs and polling

- `delegate_task` and `delegate_parallel` default to `async=true` and return a `job_id` immediately. All delegation and `invoke_*` calls require `work_dir`: an absolute path to an existing directory. Parameter aliases `task`→`prompt` and `provider`→`agent` are accepted (explicit canonical names win).
- Issue **one `get_job_result` poll per job at a time**, using `wait_sec=50` for long jobs (`wait_sec` defaults to `25` and values above `50` are clamped to `0–50`; use `0` for an immediate check). Repeat while status is `running` or `cancelling`, until a terminal status: `succeeded`, `incomplete` (exit `0` with final `completion` of `partial` or `blocked`), `failed`, `timed_out`, `cancelled`, or `interrupted`. A returned job ID is dispatch acknowledgement, not proof of success.
- Running responses include `elapsedSec`, current `round`, and (once output has been seen) `idleSec` and `lastLine`; `delegate_parallel` also reports `progress` (e.g., `"3/5 done"`), per-task status (including `round` while running and `completion`/`rounds` once done), and `queued` count—no need to read log files or sleep.
- **Completion contract, Codex goal mode & auto-continuation (MCP server only)**: For write-capable `implementation` and `scaffolding` runs, `delegate_task` and `delegate_parallel` append a completion contract requiring a final `DELEGATION_STATUS: complete|partial|blocked` line, parse and strip it (missing = `unknown`, never guessed from prose), and automatically continue `partial` exit-0 runs on the same agent up to `max_continuations` times (`0–10`, default `3` or `AGENT_DELEGATION_MAX_CONTINUATIONS`; `0` disables continuation while keeping contract/parsing). On Codex with `codex_ephemeral` unset (or `false`), Goal Mode is enabled by default: persistent thread (no `--ephemeral`), leading `create_goal`/`update_goal` instructions, ASCII junction kept alive across all rounds until cleanup at the end, `codex exec resume <session-id>` for continuations (using only allowed resume flags, process cwd, and `-c sandbox_mode`), and at most one resume on a missing status line (other providers keep `unknown` = no re-run). If the session ID is missing or resume fails before doing work (session not found, unsupported option), that round falls back to the fresh-run hand-off prompt; quota/auth/environment failures follow standard failover rules with partial-work context. Continuation stops on `complete`, `blocked`, `unknown`, unchanged remaining items, cancellation, total `timeout_sec` exhaustion, or non-zero exit. Each round writes its own log (`<runId>-r<N>-<agent>.log`). `read-only`, `analysis`, `review`, and `invoke_*` remain raw single runs with no contract, goal text, or continuation. PowerShell `delegate.ps1` does **not** inject the contract or auto-continue; it only fails over across CLIs on quota/auth/env errors.
- `get_job_status` without `job_id` lists this process's jobs; supply an ID for a compact brief (including `completion`, `rounds`, and running `round`) without outputs. `cancel_job(job_id)` terminates the child process tree and reports a brief (exit `130`).
- `invoke_agy`, `invoke_codex`, and `invoke_claude` default to synchronous raw single runs (`async=false`). Set `async=true` for long work and use the same polling flow. `delegate_*` accepts `async=false` for synchronous waiting. On `delegate_*`, `codex_ephemeral` is tri-state: unset = Goal Mode (persistent) for write-capable `implementation`/`scaffolding` and ephemeral otherwise; `true` = ephemeral with no goal text; `false` = persistent. On `invoke_codex`, `ephemeral` stays `true` by default (`false` keeps a persistent thread for goal tools).
- Desktop MCP hosts enforce their own request timeout and ignore `MCP_TOOL_TIMEOUT`. Unlimited child execution (`timeout_sec=0`) cannot override the host timeout; dispatch and poll long work.
- Finished jobs are persisted atomically to `<logsDir>/jobs/<job_id>.json` (set `AGENT_DELEGATION_LOG_DIR` to an absolute path to override) and kept on disk for **7 days**, surviving server restarts. **Running jobs do not survive restarts**: if the owning process is dead, status becomes `interrupted` so you can check the working tree and re-dispatch. Full run logs (`*.log`) are deleted automatically after **14 days**.
- Responses are compact JSON capped at `32000` chars total. `delegate_parallel` returns a structured `tasks` array (not stringified JSON) and splits the budget fairly with tail truncation; pass `task_index` (0-based) to retrieve one task with the full budget. Repeating the same finished `(job_id, task_index)` poll within 30s returns a brief unless `refetch=true`.
- Codex fails fast with exit `79` if it stays on `ERROR: Reconnecting... waiting for network` for 90s with no progress (`AGENT_DELEGATION_NETWORK_STALL_SEC`, `0` disables). In write sandboxes, `delegate_task` prepends a `git status`/`git diff` hand-off note when failing over after an attempt ran longer than 20s.

## Claude Code Workflow (Ultracode) integration

When writing a Workflow script on a Claude host, share the work between Claude, AGY and Codex without waiting to be asked: copy the `ext()` helper from `claude/workflow-guide.md` in this package and call it instead of `agent()`. Tasks are shared in proportion to live quota (up to 6 each for AGY and Codex, 12 for Claude), external CLIs first, and each task's `difficulty` sets its model and effort, so the external CLIs are never idle while they have quota (AGY / Codex go through the `external-worker` relay agent, with live quota read on every dispatch). When one is out of quota or fails, another takes over from the work already saved, using the hand-off note (changed files, commits, last output, log path). A PreToolUse hook denies scripts whose work all goes to one provider; add `// single-provider: <reason>` when that is intended. The agent and hooks are installed by `install.ps1 -Mcp`.

## Prepare

1. Read `AGENTS.md` and `AI_HANDOFF.md` in the target project when present.
2. Inspect the current branch, status, and relevant diff before delegation.
3. Check CLI quota availability with `status.ps1` or pass `-BalanceQuota` to route to a healthy provider.
4. Define one bounded objective (keep each task to **1–2 deliverables**; split larger lists into separate waves or parallel tasks), target files, constraints, and one verification command.
5. For implementation, bug fixing, refactoring, and code changes, configure **workspace-write** mode and skip-permission flags. Use read-only mode only for pure inspection or audit tasks.
6. Forbid Git mutations (commit, push, branch resets) unless the user explicitly authorized them.
7. Select child model and reasoning effort based on task complexity, provider support, and quota health. Pass `difficulty` and let it set both (see the table above).
8. Before parallel work, split the objective into independent tasks with non-overlapping `writeScope` paths.

## Resolve the installed scripts

The repository `install.ps1` synchronizes the same package into Codex, Antigravity, and Claude skill directories. Resolve any installed copy whose scripts are present:

```powershell
$delegationCandidates = @()
if ($env:CODEX_HOME) {
    $delegationCandidates += Join-Path $env:CODEX_HOME 'skills\agent-delegation-tools'
}
$delegationCandidates += @(
    (Join-Path $env:USERPROFILE '.codex\skills\agent-delegation-tools'),
    (Join-Path $env:USERPROFILE '.agents\skills\agent-delegation-tools'),
    (Join-Path $env:USERPROFILE '.claude\skills\agent-delegation-tools')
)
$delegationRoot = $delegationCandidates |
    Where-Object { Test-Path -LiteralPath (Join-Path $_ 'scripts\delegate.ps1') -PathType Leaf } |
    Select-Object -First 1
if (-not $delegationRoot) { throw 'agent-delegation-tools is not installed.' }
$delegationScripts = Join-Path $delegationRoot 'scripts'
```

Run wrappers through a per-process execution-policy override; do not change the machine or user policy.

PowerShell wrappers and the native TypeScript MCP server are deliberately retained as two front-ends. `tests/parity.Tests.ps1` enforces parity of default models and exit codes. PowerShell scripts live in `skills/agent-delegation-tools/scripts/`; the manifest is `skills/agent-delegation-tools/SKILL.md`. `install.ps1` copies this package into personal skill directories.

## Inspect usage before delegation

Use `status.ps1` when provider choice depends on remaining usage or reset time:

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'status.ps1') `
    -Agent all -Json -OutFile "$env:TEMP\delegation-status.json"
```

`-Agent` selects `all` (default), `codex`, `agy`, or `claude`. `-TimeoutSec` bounds each query (default 15), `-WorkDir` sets the directory used for the Codex query, and `-CodexPath` overrides Codex executable discovery. Without `-Json` the script prints one readable line per usage window. No query starts a model turn.

- **Codex**: Read from Codex app-server stdio JSON-RPC `account/rateLimits/read` without starting a model turn.
- **Claude Code**: Read from Anthropic OAuth endpoint `https://api.anthropic.com/api/oauth/usage` using credentials in `~/.claude/.credentials.json` (or `$env:CLAUDE_CONFIG_DIR/.credentials.json`), extracting 5-hour and 7-day usage windows with reset timestamps.
- **Antigravity (AGY)**: Run the official `/usage` slash command through the logged-in host CLI and parse authoritative 7-day plus 5-hour windows for the Gemini and Claude/GPT pools. If `/usage` does not return a weekly window, treat AGY as unavailable for quota-aware routing; the Language Server `quotaInfo` fallback is short-window diagnostics only and must never be labeled as weekly quota.

When the parent runs under `CodexSandboxOffline`, invoke external CLIs and quota readers through the registered host-side `agent_delegation` MCP server. Do not copy `auth.json`, OAuth tokens, CSRF tokens, or provider credential files into the workspace or temp directory to make a direct sandbox child inherit host authentication.

### Quota-Aware Load Balancing Rule

- When a provider has `<= 10%` remaining quota or is in an `unavailable`/rate-limited state, **do not route new tasks to it**.
- AGY has two independent pools (Gemini and Claude/GPT). Judge it only by the pool of the model it will run: an exhausted Claude/GPT pool does not block `gemini-helium`. The model is never switched automatically; if its pool is exhausted, the task goes to another provider.
- Instead, route to the healthiest provider (e.g. AGY Gemini Helium or AGY Claude / GPT) and specify fallback chains.
- Pass `-BalanceQuota` to `delegate.ps1` to perform automated quota balancing across backends.

## Choose child settings and backend

### Sandbox boundaries

Only Codex enforces an OS sandbox for `workspace-write`. AGY write modes use `--dangerously-skip-permissions`; Claude CLI write modes use `bypassPermissions`. These skip permission prompts and are **not confined to work_dir**. Treat work_dir as the starting directory, define explicit file scope, and review the actual diff. `read-only` maps to AGY plan mode, Claude plan mode, and Codex read-only; AGY/Claude plan modes are not OS filesystem isolation. `danger-full-access` removes the workspace sandbox boundary.

On Windows, Codex logs containing `helper_unknown_error: setup refresh had errors` and `write ACE failed ... open ACL target for update` can indicate that the repo folder is owned by another (orphaned) SID. This prevents sandbox ACL setup and has the same ownership cause as Git's `dubious ownership`. Fix ownership in an elevated terminal with `takeown /F <repo> /R /D Y`, replacing `<repo>` with the affected repo's absolute path, then retry. Increasing the timeout does not repair ACLs.

| Requested worker | Script | Implementation / File edit mode (Default for Coding) | Pure inspection mode |
|---|---|---|---|
| Antigravity CLI / AGY | `agy.ps1` | `-Mode workspace-write -SkipPermissions` | `-Mode plan` |
| Codex CLI | `codex.ps1` | `-Sandbox workspace-write` | `-Sandbox read-only` |
| Claude CLI | `claude.ps1` | `-Mode workspace-write` | `-Mode plan` |
| Quota-balanced routing | `delegate.ps1` | `-TaskType implementation -Sandbox workspace-write -BalanceQuota` | `-TaskType analysis` |
| Concurrent batch | `parallel.ps1` | `"sandbox": "workspace-write"` with partitioned `"writeScope"` | independent read-only tasks |

### Antigravity CLI worker (Implementation / File Modification)

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'agy.ps1') `
    -WorkDir 'C:\path\to\project' -Mode workspace-write -SkipPermissions `
    -Model 'gemini-helium' -Effort low `
    -OutFile "$env:TEMP\agy-worker.txt" `
    'Implement the authentication middleware in src/auth.ts and update tests.'
```

Use `gemini-helium` (with `-Effort low|medium|high|xhigh`, `gemini-helium-high`, or `gemini-helium-low`) for fast scaffolding, implementation, or deep reasoning plans. AGY also supports `gemini-4-neon` (with `-Effort low|medium|high|xhigh`), `gemini-4-carbon` (with `-Effort low|medium|high`), `gemini-4-hydrogen` (with `-Effort low|medium|high|xhigh`), `gemini-pro-orchestrator-neon` (`Orchestrator (Neon)`, fixed effort — omits `--effort`), `gemini-pro-orchestrator` (`Orchestrator (Carbon)`, fixed effort — omits `--effort`), `claude-opus-5-5` (`low|medium|high`), `claude-sonnet-5-5` (`low|medium|high`), and legacy aliases (`gemini-pro-orchestrator-argon`, `gemini-4-argon`, `gemini-3.8-flash`, `gpt-oss-120b-medium`). Use `-SkipPermissions` with write modes so headless runs do not block on terminal prompts. AGY enforces `-PrintTimeout` itself; the default `0` waits until the turn completes.

### Codex CLI worker (Implementation / File Modification)

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'codex.ps1') `
    -WorkDir 'C:\path\to\project' -Sandbox workspace-write -Model 'gpt-6.1-terra' -Effort low `
    -ApproveForMe -Ephemeral -OutFile "$env:TEMP\codex-worker.txt" `
    'Refactor the database repository in src/db.ts to use connection pooling.'
```

Use `-AddDir` for extra workspaces. The wrapper gives non-ASCII paths collision-safe ASCII junctions. It resolves the executable from `-CodexPath` or `CODEX_CLI_PATH`, then an explicit `CODEX_HOME`, then the self-updating standalone install (`~/.codex/packages/standalone/current/bin`), then the newest Desktop-managed bundle that contains both `codex.exe` and its matching `codex-code-mode-host.exe`, then `~/.codex/.sandbox-bin`, and only then PATH. This keeps host-side MCP workers from selecting an incomplete sandbox-bin copy whose tool calls fail closed. `-ApproveForMe` is optional and requires `workspace-write`; current Codex CLI makes that flag imply the workspace-write sandbox, so the wrapper deliberately omits the incompatible duplicate `--sandbox workspace-write` argument.

### Claude CLI worker (Implementation / File Modification)

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'claude.ps1') `
    -WorkDir 'C:\path\to\project' -Mode workspace-write -Context isolated `
    -Model 'claude-sonnet-5-5' -Effort low -OutFile "$env:TEMP\claude-worker.txt" `
    'Add input sanitization to src/routes.ts and verify error handling.'
```

The wrapper sends the prompt through UTF-8 stdin, disables prompt suggestions, avoids session persistence, and enforces `-TimeoutSec` only when one is given (default `0` = no limit). Keep `-Context isolated` unless project skills, hooks, or configuration are required.

### Unified dispatcher (with Quota-Aware Rebalance & Write Permissions)

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'delegate.ps1') `
    -TaskType implementation -Sandbox workspace-write -BalanceQuota `
    -WorkDir 'C:\path\to\project' `
    -AgyModel 'gemini-helium' -AgyEffort low -CodexModel 'gpt-6.1-terra' -CodexEffort low `
    -ClaudeModel 'claude-sonnet-5-5' -ClaudeEffort low -OutFile "$env:TEMP\worker.txt" `
    'Implement the requested feature in src/service.ts and verify tests pass.'
```

`-BalanceQuota` automatically reads live quota health from `status.ps1`. If the default backend for the task type has low or exhausted quota, the dispatcher dynamically rebalances the task to the healthiest available provider and populates healthy fallback candidates.

Selection precedence is: explicit user-provided provider setting, explicit user-provided primary `-Model`/`-Effort`, then the parent's automatic choice.

The dispatcher recognizes quota exhaustion from nonzero CLI failures (such as quota/usage-limit exhaustion, rate limiting, resource exhaustion, insufficient credits, and HTTP 429) and Claude JSON error envelopes (`is_error=true`). A fallback receives the original task, current worktree, and bounded prior output. If every candidate is exhausted, the dispatcher exits `75`; a wall-clock timeout exits `124`.

### Concurrent batch with synchronization barrier

Create a UTF-8 JSON task file. Each object accepts dispatcher settings plus `name`, `prompt`, optional `taskTimeoutSec`, and `writeScope`:

```json
[
  {
    "name": "api-implementation",
    "prompt": "Implement and test the API parser in src/api. Do not commit or push.",
    "agent": "auto",
    "taskType": "implementation",
    "sandbox": "workspace-write",
    "balanceQuota": true,
    "writeScope": ["src/api", "tests/api"],
    "agyEffort": "medium"
  },
  {
    "name": "docs-update",
    "prompt": "Update the API reference documentation in docs. Do not commit or push.",
    "agent": "auto",
    "taskType": "implementation",
    "sandbox": "workspace-write",
    "balanceQuota": true,
    "writeScope": ["docs"],
    "agyEffort": "low"
  }
]
```

Run the batch into a new or empty results directory:

```powershell
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $delegationScripts 'parallel.ps1') `
    -TaskFile 'C:\path\to\tasks.json' `
    -ResultsDir "$env:TEMP\delegation-results" `
    -WorkDir 'C:\path\to\project' `
    -MaxConcurrency 2 -Json
```

`parallel.ps1` launches at most `MaxConcurrency` independent dispatcher processes, waits until every task finishes or times out, and writes one `summary.json` plus isolated `final.txt`, `raw.txt`, `stdout.txt`, `stderr.txt`, and `result.json` files per task. It rejects duplicate task names, `danger-full-access`, missing write scopes, overlapping write scopes, non-empty result directories, and recursive delegation. A task-level timeout terminates only that task's process tree. Aggregate exit is `0` when all tasks succeed, `124` when any task times out, and `1` for other mixed failures; each task's original exit code remains in the summary.

Workers do not message each other directly. The shared synchronization point is the completed summary and current worktree. For dependencies, run multiple explicit waves: parallel discovery, parent synthesis, then a later implementation or review batch. Never schedule tasks that must read another task's in-flight edits in the same wave.

## Exit codes

The single source of truth is `mcp-server/src/core/types.ts` (`EXIT_CODES`). Keep this table and README aligned with it; default models/effort are defined in `mcp-server/src/core/defaults.ts`.

| Code | Meaning | Handling |
|---|---|---|
| `0` | Success | Read results and verify changes. |
| `1` | Generic failure | Inspect stderr and full log. |
| `10` | Single provider quota exceeded | Dispatcher can fail over to a healthy provider. |
| `75` | All providers depleted / recursive delegation refused | Wait for quota reset or remove recursion; never bypass the depth guard. |
| `78` | Config/auth error | Correct configuration or sign in; not quota exhaustion. |
| `79` | Environment failure (e.g. Codex Windows sandbox setup failed, or Codex endpoint unreachable for 90s via `AGENT_DELEGATION_NETWORK_STALL_SEC`) | Dispatcher fails over; inspect attempts and repair the environment. |
| `124` | Timeout | Child execution defaults to unlimited; explicit positive timeouts and quota-query deadlines remain enforced. |
| `130` | Cancelled | Child process tree is terminated. |

### Signed-out CLI recovery

`agy.ps1`, `codex.ps1`, and `claude.ps1` recognize a not-signed-in CLI in the child output, exit `78`, and append the sign-in command for that provider: `agy`, `codex login`, or `claude auth login`.

Exit `78` is a configuration failure, not quota exhaustion. The dispatcher does not fall back to another provider for it, and no delegated work was performed. Report it, ask the user to complete that CLI's interactive sign-in, then retry the same task. Do not substitute API-key credentials for a subscription sign-in unless the user asks for that.

## Review

1. Read output files as UTF-8, and check job `status`, `completion` (`complete` / `partial` / `blocked` / `unknown`), and `rounds`. Exit code `0` with status `incomplete` means work remains or is blocked—never treat exit `0` alone as proof of completion.
2. Inspect status and diff directly; never treat a worker summary as proof.
3. Run proportionate verification yourself.
4. Update `AI_HANDOFF.md` after material results or failed attempts.
5. Identify child-created temporary or untracked artifacts from `git status`; remove only artifacts proven to belong to the run.
6. Report real exit codes, `completion` / `rounds`, timeouts, denied permissions, and unverified behavior plainly.

All entry points reject recursive external delegation through `AGENT_DELEGATION_DEPTH`. Do not bypass that guard. Quota fallback inside one task remains sequential; only `parallel.ps1` may fan out independent tasks under the parent-selected concurrency limit.
