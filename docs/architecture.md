# Architecture and Front-End Parity

This document outlines the dual front-end architecture of **Agent Delegation Tools**, the shared model and exit-code contract, and the automated parity enforcement mechanism.

---

## 1. Dual Front-End Design

The repository deliberately maintains two independent front-ends for subagent delegation:

1. **Native TypeScript MCP Server (`mcp-server/`)**:
   - Implements the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) over standard I/O (stdio).
   - Designed for seamless, strongly-typed JSON-RPC integration with AI host applications (Claude Desktop, Google Antigravity / Gemini CLI, Codex CLI, Cursor, Windsurf, Zed, VS Code Copilot).
   - Operates 100% natively in Node.js/TypeScript without bridging through PowerShell.
   - Features in-memory TTL caching (10-second quota cache) and an asynchronous job management registry (`get_job_status`, `get_job_result`, `cancel_job`).

2. **Standalone PowerShell CLI Wrappers (`skills/agent-delegation-tools/scripts/`)**:
   - Designed for direct execution in Windows terminal sessions, interactive scripting, headless CI/CD, and environments without active MCP host connections.
   - Wraps external CLI binaries (`agy`, `codex`, `claude`) directly with argument translation, Windows UTF-8 console setup, NTFS ASCII junction handling, and quota queries.

Both front-ends are first-class citizens and must remain synchronized in behavior, default configurations, and exit codes.

---

## 2. Single Source of Truth & Parity Contract

To avoid configuration drift between the TypeScript MCP implementation and the PowerShell wrappers, single sources of truth are established:

### Default Models and Reasoning Effort
- **Source of Truth**: [`mcp-server/src/core/defaults.ts`](../mcp-server/src/core/defaults.ts) (`DEFAULT_MODELS`, `DEFAULT_SANDBOX`).
- Current canonical matrix:
  - **Antigravity (AGY)**: `gemini-helium`, effort `low`
  - **OpenAI Codex CLI**: `gpt-6.1-terra`, effort `low`
  - **Anthropic Claude CLI**: `claude-sonnet-5-5`, effort `low`
  - **Default Sandbox**: `workspace-write`
- `DIFFICULTY_MODELS` maps a task's `difficulty` to model and effort per provider and is resolved inside `delegateTask`, so a failover keeps the level. `MODEL_RATES` holds the API list prices shown next to it. `workflow-guide.md` repeats both, and `delegate.ps1` the mapping.

### Exit Codes
- **Source of Truth**: [`mcp-server/src/core/types.ts`](../mcp-server/src/core/types.ts) (`EXIT_CODES`).
- Canonical numeric exit codes:
  - `0`: **Success** (`SUCCESS`)
  - `1`: **Generic failure** (`GENERIC_FAILURE`)
  - `10`: **Single provider quota exceeded** (`QUOTA_EXCEEDED`)
  - `75`: **All providers depleted / recursive delegation refused** (`ALL_DEPLETED`)
  - `78`: **Configuration / authentication error** (`CONFIG_AUTH_ERROR`)
  - `79`: **Environment failure** (`ENVIRONMENT_FAILURE`, e.g., Codex Windows sandbox setup failed, or Codex endpoint unreachable for 90s — configurable via `AGENT_DELEGATION_NETWORK_STALL_SEC`)
  - `124`: **Execution timeout** (`TIMEOUT`)
  - `130`: **Cancelled** (`CANCELLED`)

### Automated Parity Enforcement
- Parity between TypeScript definitions and PowerShell script defaults is strictly enforced by `tests/parity.Tests.ps1`:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/parity.Tests.ps1
  ```
- Any modification to default models, effort levels, or exit codes must update both `mcp-server/src/core/` and the PowerShell wrappers synchronously.

---

## 3. PowerShell Skill Package

PowerShell scripts live exclusively in `skills/agent-delegation-tools/scripts/`, and the manifest is `skills/agent-delegation-tools/SKILL.md`. Edit this package directly; `install.ps1` copies it into the supported personal skill directories.

From the repository root:

```powershell
.\skills\agent-delegation-tools\scripts\status.ps1 -Agent all
```

---

### Claude Code Workflow bridge

Workflow scripts can only spawn Claude agents, so `claude/` in the skill package bridges them to the MCP server: `ext()` (in `workflow-guide.md`) -> `external-worker` agent -> `delegate_task` with `external_only=true`. `external_only` keeps the host's provider out of the candidate list and returns exit 75 without launching anything when no external CLI is healthy; `ext()` then hands the task to a native Claude agent. `ext()` keeps a slot pool in the script. Its size comes from `get_agent_quotas` with `slots_only` (`recommendWorkerSlots`), read by a relay agent at the start, every 8 finished tasks, and after an external failure. Each task goes to the provider with the lowest share of its slots in use, external CLIs first on ties. A task without a `difficulty` is rated by Haiku, and a failure that is not about quota or environment moves it one level up. Assignment therefore depends on completion order, so a resumed run may re-run tasks that would otherwise come from cache. `workflow-hook.mjs` injects the guide at session start and denies scripts whose work all goes to one provider or whose `agent()` calls name no model. `register.ts` installs the agent file and merges the hooks into `~/.claude/settings.json`; the hook runs from this checkout. An interrupted write-capable run leaves a hand-off note (`core/handoff.ts`): files changed and commits made since that agent started, its last output, and the log path. Notes accumulate across providers, are appended to the next provider's prompt, and are returned as `handoff` when every candidate fails, so `ext()` can pass them to Claude. The harness also shows each workflow agent the user's latest message, which the relay prompt must address, otherwise the relay may act on that message instead of its task.

## 4. Asynchronous MCP Job Architecture

Desktop MCP hosts (such as Claude Desktop and VS Code) enforce hard internal request timeouts on tool calls (typically 30–60 seconds) and completely ignore server-side timeout configurations such as `MCP_TOOL_TIMEOUT`. Large coding and refactoring tasks running on external CLIs often take several minutes.

To bridge this constraint:
- `delegate_task` and `delegate_parallel` default to `async: true`, dispatching the subagent to a background worker and immediately returning an alphanumeric `job_id`.
- Host agents issue **one `get_job_result(job_id, wait_sec)` poll per job at a time**, using `wait_sec=50` for long jobs (`wait_sec` defaults to 25s and values above 50 are clamped to `0–50`), until the job reaches a terminal status: `succeeded`, `incomplete` (exit code `0` with final `completion` of `partial` or `blocked`), `failed`, `timed_out`, `cancelled`, or `interrupted`.
- While running, responses include `elapsedSec`, current `round` (when started), and (once output has arrived) `idleSec` and `lastLine`; `delegate_parallel` adds `progress` (e.g., `"3/5 done"`), per-task states (with `round` while running and `completion`/`rounds` once done), and a `queued` count so callers do not need to tail logs or sleep.
- **Completion contract, Codex goal mode & auto-continuation (MCP server only)**: For write-capable `implementation` and `scaffolding` runs, `delegate_task` and `delegate_parallel` append a completion contract requiring a final `DELEGATION_STATUS: complete|partial|blocked` line, parse and strip that line (missing = `unknown`), and automatically continue `partial` exit-0 runs on the same agent up to `max_continuations` times (0–10; default `3` or `AGENT_DELEGATION_MAX_CONTINUATIONS`). For Codex runs with `codex_ephemeral` unset (or `false`), Goal Mode is enabled by default: persistent thread (no `--ephemeral`), leading `create_goal`/`update_goal` instructions (without duplicating the completion contract), ASCII junction kept alive across all rounds and cleaned up at the end, `codex exec resume <session-id>` for continuations (using only allowed resume flags, process cwd, and `-c sandbox_mode`), and at most one resume when the status line is missing. Missing session IDs or pre-work resume failures (session not found, unsupported option) fall back to the fresh-run hand-off prompt for that round; quota/auth/environment failures follow standard failover rules with partial-work context. Non-Codex providers keep `unknown` = no re-run. Continuation stops on `complete`, `blocked`, `unknown`, unchanged remaining items, cancellation, non-zero exit, or exhaustion of the total `timeout_sec` budget. Every round is recorded in `attempts` and written to its own log (`<runId>-r<N>-<agent>.log`). `read-only`, `analysis`, `review`, `invoke_*`, and the PowerShell `delegate.ps1` wrapper do not inject the contract/goal text or auto-continue.
- `get_job_status` lists this process's jobs (without `job_id`) or returns a compact brief without outputs. `cancel_job(job_id)` aborts the task, terminates the child process tree using `taskkill /PID <pid> /T /F` (with native fallback), and returns a brief.
- **Persistence & retention**: Job records are atomically written to `<logsDir>/jobs/<job_id>.json`, where `<logsDir>` honors `AGENT_DELEGATION_LOG_DIR` (absolute path) or defaults to the tmp log directory. Finished jobs are retained on disk for **7 days** and survive server restarts. Running jobs do **not** survive restarts: if the owning PID is no longer alive, lookups report status `interrupted` so the caller can inspect the working tree and re-dispatch.
- **Compact structured payloads & response budget**: Job responses and synchronous `delegate_parallel` responses emit compact JSON within a `32000`-char total budget (`MAX_RESPONSE_CHARS`). `delegate_parallel` returns a structured `tasks` array directly (no stringified JSON inside `result`), sharing the remaining budget fairly and tail-truncating large outputs; pass `task_index` (0-based) to fetch a single task with the full budget. Duplicate polls for the same finished `(job_id, task_index)` within 30s return a brief unless `refetch=true`.
- **Input tolerance & invoker safeguards**: Arguments accept `task`→`prompt` and `provider`→`agent` aliases (explicit canonical names win). `codex_ephemeral` on `delegate_*` is tri-state: unset = Goal Mode (persistent) for write-capable `implementation`/`scaffolding` and ephemeral otherwise; `true` = ephemeral without goal instructions; `false` = persistent. `invoke_codex`'s `ephemeral` stays `true` by default (`false` drops `--ephemeral`). Codex kills the process tree with exit `79` after 90s stuck on `ERROR: Reconnecting... waiting for network` before any progress (`AGENT_DELEGATION_NETWORK_STALL_SEC`, `0` disables). In write sandboxes, `delegate_task` prepends a git-status/diff hand-off note when failing over after an attempt ran longer than 20s.
- Full process output logs are written to `<logsDir>/<runId>-<agent>.log`, and tool responses provide a tail-truncated view pointing to the full log path. Run logs older than **14 days** are deleted automatically (checked at most once an hour, when a new log is written); only files matching the names this server generates are touched.
