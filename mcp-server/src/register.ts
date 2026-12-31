import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { getAgentQuotasSchema } from './tools/quota.js';
import { delegateTaskSchema, delegateParallelSchema } from './tools/delegate.js';
import { invokeAgySchema, invokeCodexSchema, invokeClaudeSchema } from './tools/invokers.js';
import { configureAdvisorSchema, consultAdvisorSchema } from './tools/advisor.js';
import { getJobStatusSchema, getJobResultSchema, cancelJobSchema } from './tools/jobs.js';
import { ADVISOR_MODELS, DEFAULT_MODELS } from './core/defaults.js';
import { buildDelegationPolicy } from './index.js';
import { relaxAdvertisedSchema } from './utils/normalize-arguments.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Root of mcp-server is __dirname / .. (when compiled in dist/)
export const mcpServerRoot = path.resolve(__dirname, '..');
export const serverIndexPath = path.join(mcpServerRoot, 'dist', 'index.js').replace(/\\/g, '/');
const claudeWorkflowDir = path.resolve(mcpServerRoot, '..', 'skills', 'agent-delegation-tools', 'claude');
export const externalWorkerSourcePath = path.join(claudeWorkflowDir, 'external-worker.md');
export const workflowHookPath = path.join(claudeWorkflowDir, 'workflow-hook.mjs').replace(/\\/g, '/');
const WORKFLOW_HOOK_MARKER = 'workflow-hook.mjs';

export const tools = [
  {
    name: 'get_agent_quotas',
    description:
      'Inspect live 7-day subscription quotas, shorter rate-limit windows, and login availability across Antigravity CLI, Codex CLI, and Claude Code without starting a model turn. AGY uses the official /usage slash command. Features built-in 10-second TTL caching.',
    schema: getAgentQuotasSchema,
  },
  {
    name: 'delegate_task',
    description:
      `PREFERRED way to get work done: hand a task to an external subagent CLI instead of doing it in the parent agent. Auto-routes by task type and live quota (agy = ${DEFAULT_MODELS.agy.model} ${DEFAULT_MODELS.agy.effort}, codex = ${DEFAULT_MODELS.codex.model} ${DEFAULT_MODELS.codex.effort}), fails over when a provider is depleted, and runs write-capable by default so the subagent edits files under work_dir without any approval prompt.`,
    schema: delegateTaskSchema,
  },
  {
    name: 'delegate_parallel',
    description:
      'Run a batch of independent tasks concurrently, spread round-robin across the external CLIs with quota-aware failover. Use for multi-component builds, per-file refactors, and fan-out research.',
    schema: delegateParallelSchema,
  },
  {
    name: 'invoke_agy',
    description:
      `Directly invoke the Google Antigravity (AGY) CLI subagent. Defaults: ${DEFAULT_MODELS.agy.model}, effort ${DEFAULT_MODELS.agy.effort}, accept-edits mode with permission prompts skipped.`,
    schema: invokeAgySchema,
  },
  {
    name: 'invoke_codex',
    description:
      `Directly invoke the OpenAI Codex CLI subagent. Defaults: ${DEFAULT_MODELS.codex.model}, effort ${DEFAULT_MODELS.codex.effort}, workspace-write sandbox with approvals auto-handled. Handles non-ASCII Windows paths via junction aliases.`,
    schema: invokeCodexSchema,
  },
  {
    name: 'invoke_claude',
    description:
      `Directly invoke the Anthropic Claude CLI subagent (${DEFAULT_MODELS.claude.model}, effort ${DEFAULT_MODELS.claude.effort}) with token-isolated context (--safe-mode) and session resume.`,
    schema: invokeClaudeSchema,
  },
  {
    name: 'consult_advisor',
    description:
      `Advisor Mode (read-only cross-provider consultation). Consult the strongest callable model of AGY (${ADVISOR_MODELS.agy.model} ${ADVISOR_MODELS.agy.effort}), Codex (${ADVISOR_MODELS.codex.model} ${ADVISOR_MODELS.codex.effort}), or Claude (${ADVISOR_MODELS.claude.model} ${ADVISOR_MODELS.claude.effort}) for hard bugs, architecture decisions, or design tradeoffs without modifying files.`,
    schema: consultAdvisorSchema,
  },
  {
    name: 'configure_advisor',
    description:
      'View or set the active session Advisor provider/model/effort used by consult_advisor (auto|agy|codex|claude). Call with no arguments to inspect current settings and strongest defaults.',
    schema: configureAdvisorSchema,
  },
  {
    name: 'get_job_status',
    description: 'Get brief job status; omit job_id to list retained jobs.',
    schema: getJobStatusSchema,
  },
  {
    name: 'get_job_result',
    description: 'Wait up to wait_sec (default 25, max 50) for a job; returns progress while running and the result when finished. Issue one poll per job at a time. Use task_index for one parallel task and refetch=true to retrieve a recent result again.',
    schema: getJobResultSchema,
  },
  {
    name: 'cancel_job',
    description: 'Abort a running job and terminate its child process tree.',
    schema: cancelJobSchema,
  },
];

// Node executables shipped inside these directories are replaced on every Codex
// update (the folder name is a per-build hash), so baking one into config.toml
// leaves a dangling `command` the next time Codex updates.
const VOLATILE_NODE_MARKERS = [path.join('OpenAI', 'Codex', 'runtimes'), 'cua_node', path.join('hermes', 'tmp')];

export function isVolatileNodePath(candidate: string): boolean {
  const normalized = candidate.replace(/\//g, '\\').toLowerCase();
  return VOLATILE_NODE_MARKERS.some((marker) => normalized.includes(marker.toLowerCase()));
}

// Look for a durable `node` on PATH, skipping the volatile Codex runtime dirs.
export function findStableNodeOnPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const rawPath = env.PATH || (env as Record<string, string | undefined>).Path || '';
  if (!rawPath) return null;
  const exts = process.platform === 'win32' ? ['.exe', '', '.cmd'] : [''];
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir || isVolatileNodePath(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `node${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore unreadable PATH entry
      }
    }
  }
  return null;
}

export function resolveNodePath(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env.CODEX_MCP_NODE_PATH;
  if (custom && custom.trim().length > 0) {
    const trimmed = custom.trim();
    try {
      if (fs.existsSync(trimmed)) {
        const stat = fs.statSync(trimmed);
        if (stat.isFile()) {
          return trimmed;
        }
      }
    } catch {
      // Fall through to the PATH scan / process.execPath
    }
  }

  // Prefer a stable node on PATH over process.execPath, which — when this script
  // is run by Codex's bundled node — points at a per-update runtime folder.
  const stable = findStableNodeOnPath(env);
  if (stable) return stable;

  if (isVolatileNodePath(process.execPath)) {
    console.warn(
      `[WARN] Falling back to a volatile Node path (${process.execPath}). ` +
        'Set CODEX_MCP_NODE_PATH to a durable node.exe and re-run register, or the MCP server will break on the next Codex update.'
    );
  }
  return process.execPath;
}

export interface TomlSection {
  header: string | null;
  rawTableName: string | null;
  lines: string[];
}

export function splitTomlSections(content: string): TomlSection[] {
  const lines = content.split(/\r?\n/);
  const sections: TomlSection[] = [];
  let currentSection: TomlSection = {
    header: null,
    rawTableName: null,
    lines: [],
  };

  const headerRegex = /^\s*\[(\[?)([^[\]]+)(\]?)\s*\]\s*(?:#.*)?$/;

  for (const line of lines) {
    const match = line.match(headerRegex);
    if (match) {
      if (currentSection.header !== null || currentSection.lines.length > 0) {
        sections.push(currentSection);
      }
      currentSection = {
        header: line,
        rawTableName: match[2].trim(),
        lines: [line],
      };
    } else {
      currentSection.lines.push(line);
    }
  }

  if (currentSection.header !== null || currentSection.lines.length > 0) {
    sections.push(currentSection);
  }

  return sections;
}

export function isDelegationSection(rawName: string | null): boolean {
  if (!rawName) return false;
  const unquoted = rawName.replace(/"/g, '').trim();
  return (
    unquoted === 'mcp_servers.agent_delegation' ||
    unquoted.startsWith('mcp_servers.agent_delegation.') ||
    unquoted === 'mcp_servers.agent-delegation' ||
    unquoted.startsWith('mcp_servers.agent-delegation.')
  );
}

/**
 * Subagents run without a time limit, so the hosts must not abandon a
 * long-running delegation call either: 24 hours per MCP tool call.
 */
export const HOST_TOOL_TIMEOUT_SEC = 86_400;

export function buildCodexTomlSection(nodePath: string, serverPath: string): string {
  const nodeToml = JSON.stringify(nodePath);
  const serverToml = JSON.stringify(serverPath);
  return `[mcp_servers.agent_delegation]\ncommand = ${nodeToml}\nargs = [${serverToml}]\ntool_timeout_sec = ${HOST_TOOL_TIMEOUT_SEC}\n\n[mcp_servers.agent_delegation.env]\nDELEGATION_HOST = "codex"`;
}

export function updateCodexToml(
  content: string,
  nodePath: string,
  serverPath: string
): string {
  const sections = splitTomlSections(content);
  const delegationBlock = buildCodexTomlSection(nodePath, serverPath);

  let placed = false;
  const resultSections: string[] = [];

  for (const section of sections) {
    if (isDelegationSection(section.rawTableName)) {
      if (!placed) {
        resultSections.push(delegationBlock);
        placed = true;
      }
      continue;
    }

    const text = section.lines.join('\n').trim();
    if (text.length > 0) {
      resultSections.push(text);
    }
  }

  if (!placed) {
    resultSections.push(delegationBlock);
  }

  return resultSections.join('\n\n') + '\n';
}

export function registerAntigravityGlobal(home: string, serverPath: string, nodePath: string = resolveNodePath()) {
  const configPath = path.join(home, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  let config: any = { mcpServers: {} };
  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!config.mcpServers) config.mcpServers = {};
    } catch {
      config = { mcpServers: {} };
    }
  }
  const existingEnv = config.mcpServers['agent-delegation']?.env;
  config.mcpServers['agent-delegation'] = {
    command: nodePath,
    args: [serverPath],
    env: {
      ...(existingEnv && typeof existingEnv === 'object' ? existingEnv : {}),
      DELEGATION_HOST: 'agy',
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  console.log(`[OK] Antigravity Global MCP: ${configPath}`);
}

export function registerAntigravitySchemas(home: string) {
  const mcpDir = path.join(home, '.gemini', 'antigravity', 'mcp', 'agent-delegation');
  fs.mkdirSync(mcpDir, { recursive: true });

  for (const t of tools) {
    const rawSchema = relaxAdvertisedSchema(t.name, zodToJsonSchema(t.schema, { target: 'openApi3' }) as any);
    const toolJson = {
      name: t.name,
      description: t.description,
      parameters: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: rawSchema.properties || {},
        required: rawSchema.required || [],
      },
    };
    if (rawSchema.required && rawSchema.required.length === 0) {
      delete (toolJson.parameters as any).required;
    }
    const targetFile = path.join(mcpDir, `${t.name}.json`);
    fs.writeFileSync(targetFile, JSON.stringify(toolJson, null, 2), 'utf8');
  }

  for (const stale of ['invoke_local.json', 'list_local_models.json']) {
    const stalePath = path.join(mcpDir, stale);
    if (fs.existsSync(stalePath)) {
      fs.unlinkSync(stalePath);
    }
  }

  const instructionsPath = path.join(mcpDir, 'instructions.md');
  fs.writeFileSync(instructionsPath, buildDelegationPolicy('agy') + '\n', 'utf8');
  console.log(`[OK] Antigravity Tool Schemas: ${mcpDir}`);
}

export const ANTIGRAVITY_DELEGATION_PERMISSION_GRANTS: readonly string[] = [
  'mcp(agent-delegation/delegate_task)',
  'mcp(agent-delegation/delegate_parallel)',
  'mcp(agent-delegation/invoke_codex)',
  'mcp(agent-delegation/invoke_claude)',
  'mcp(agent-delegation/invoke_agy)',
  'mcp(agent-delegation/consult_advisor)',
  'mcp(agent-delegation/configure_advisor)',
  'mcp(agent-delegation/get_agent_quotas)',
  'mcp(agent-delegation/get_job_status)',
  'mcp(agent-delegation/get_job_result)',
  'mcp(agent-delegation/cancel_job)',
];

export function mergeAntigravityPermissionGrants(config: any): any {
  const next = config && typeof config === 'object' ? { ...config } : {};
  const userSettings = next.userSettings && typeof next.userSettings === 'object' ? { ...next.userSettings } : {};
  const grants =
    userSettings.globalPermissionGrants && typeof userSettings.globalPermissionGrants === 'object'
      ? { ...userSettings.globalPermissionGrants }
      : {};
  const existingAllow = Array.isArray(grants.allow) ? [...grants.allow] : [];

  for (const grant of ANTIGRAVITY_DELEGATION_PERMISSION_GRANTS) {
    if (!existingAllow.includes(grant)) {
      existingAllow.push(grant);
    }
  }

  grants.allow = existingAllow;
  userSettings.globalPermissionGrants = grants;
  next.userSettings = userSettings;
  return next;
}

export function registerAntigravityPermissions(home: string) {
  const configPath = path.join(home, '.gemini', 'config', 'config.json');
  if (!fs.existsSync(configPath)) return;
  try {
    const original = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const updated = mergeAntigravityPermissionGrants(original);
    fs.writeFileSync(configPath, JSON.stringify(updated, null, 2), 'utf8');
    console.log(`[OK] Antigravity Permission Grants: ${configPath}`);
  } catch (e: any) {
    console.warn(`[WARN] Failed to update ${configPath}: ${e.message}`);
  }
}

/**
 * Antigravity's IDE user data moved from %APPDATA%\Antigravity to
 * %APPDATA%\Antigravity IDE. Prefer the current folder and fall back to the
 * legacy one; returns null when neither User folder exists.
 */
export const ANTIGRAVITY_APPDATA_DIRS = ['Antigravity IDE', 'Antigravity'];

export function resolveAntigravityUserSettingsPath(appdata: string): string | null {
  for (const dir of ANTIGRAVITY_APPDATA_DIRS) {
    const userDir = path.join(appdata, dir, 'User');
    if (fs.existsSync(userDir)) return path.join(userDir, 'settings.json');
  }
  return null;
}

export function registerAntigravityUserSettings(appdata: string, serverPath: string, nodePath: string = resolveNodePath()) {
  const settingsPath = resolveAntigravityUserSettingsPath(appdata);
  if (settingsPath) {
    let settings: any = {};
    if (fs.existsSync(settingsPath)) {
      try {
        settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      } catch {}
    }
    if (!settings['mcp.servers']) settings['mcp.servers'] = {};
    const existingEnv = settings['mcp.servers']['agent-delegation']?.env;
    settings['mcp.servers']['agent-delegation'] = {
      command: nodePath,
      args: [serverPath],
      env: {
        ...(existingEnv && typeof existingEnv === 'object' ? existingEnv : {}),
        DELEGATION_HOST: 'agy',
      },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 4), 'utf8');
    console.log(`[OK] Antigravity User Settings: ${settingsPath}`);
  }
}

export function registerClaudeDesktop(appdata: string, serverPath: string, nodePath: string = resolveNodePath()) {
  const configPath = path.join(appdata, 'Claude', 'claude_desktop_config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  let config: any = { mcpServers: {} };
  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!config.mcpServers) config.mcpServers = {};
    } catch {
      config = { mcpServers: {} };
    }
  }
  const existingEnv = config.mcpServers['agent-delegation']?.env;
  config.mcpServers['agent-delegation'] = {
    command: nodePath,
    args: [serverPath],
    env: {
      ...(existingEnv && typeof existingEnv === 'object' ? existingEnv : {}),
      DELEGATION_HOST: 'claude',
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  console.log(`[OK] Claude Desktop: ${configPath}`);
}

export function registerClaudeCli(home: string, serverPath: string, nodePath: string = resolveNodePath()) {
  const configPath = path.join(home, '.claude.json');
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!config.mcpServers) config.mcpServers = {};
      const existingEnv = config.mcpServers['agent-delegation']?.env;
      config.mcpServers['agent-delegation'] = {
        command: nodePath,
        args: [serverPath],
        env: {
          ...(existingEnv && typeof existingEnv === 'object' ? existingEnv : {}),
          DELEGATION_HOST: 'claude',
        },
      };
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
      console.log(`[OK] Claude Code CLI: ${configPath}`);
    } catch (e: any) {
      console.warn(`[WARN] Failed to update ${configPath}: ${e.message}`);
    }
  }
}

/**
 * Claude Code reads its MCP tool-call timeout (milliseconds) from the
 * MCP_TOOL_TIMEOUT environment variable; set it through ~/.claude/settings.json
 * while preserving every other setting.
 */
export function updateClaudeSettingsTimeout(settings: any): any {
  const next = settings && typeof settings === 'object' ? { ...settings } : {};
  next.env = { ...(next.env || {}), MCP_TOOL_TIMEOUT: String(HOST_TOOL_TIMEOUT_SEC * 1000) };
  return next;
}

export function registerClaudeToolTimeout(home: string) {
  const configPath = path.join(home, '.claude', 'settings.json');
  try {
    const original = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(updateClaudeSettingsTimeout(original), null, 2), 'utf8');
    console.log(`[OK] Claude Code MCP_TOOL_TIMEOUT: ${configPath}`);
  } catch (e: any) {
    console.warn(`[WARN] Failed to update ${configPath}: ${e.message}`);
  }
}

export function registerClaudeWorkflowAgent(home: string) {
  const targetPath = path.join(home, '.claude', 'agents', 'external-worker.md');
  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(externalWorkerSourcePath, targetPath);
    console.log(`[OK] Claude Code Workflow agent: ${targetPath}`);
  } catch (e: any) {
    console.warn(`[WARN] Failed to install ${targetPath}: ${e.message}`);
  }
}

function isWorkflowHookEntry(entry: any): boolean {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.command === 'string' && entry.command.includes(WORKFLOW_HOOK_MARKER)) {
    return true;
  }
  if (
    Array.isArray(entry.args) &&
    entry.args.some((arg: any) => typeof arg === 'string' && arg.includes(WORKFLOW_HOOK_MARKER))
  ) {
    return true;
  }
  return false;
}

export function mergeWorkflowHooks(settings: any, nodePath: string, hookPath: string): any {
  const next = settings && typeof settings === 'object' && !Array.isArray(settings) ? { ...settings } : {};
  const sourceHooks =
    next.hooks && typeof next.hooks === 'object' && !Array.isArray(next.hooks) ? next.hooks : {};
  const hooks: Record<string, any> = {};

  for (const [event, value] of Object.entries(sourceHooks)) {
    if (!Array.isArray(value)) {
      hooks[event] = value;
      continue;
    }

    const filteredGroups: any[] = [];
    for (const group of value) {
      if (group && typeof group === 'object' && Array.isArray(group.hooks)) {
        const remainingHooks = group.hooks.filter((entry: any) => !isWorkflowHookEntry(entry));
        if (remainingHooks.length > 0) {
          filteredGroups.push({ ...group, hooks: remainingHooks });
        }
      } else {
        filteredGroups.push(group);
      }
    }

    if (filteredGroups.length > 0) {
      hooks[event] = filteredGroups;
    }
  }

  const sessionStart = Array.isArray(hooks.SessionStart) ? [...hooks.SessionStart] : [];
  sessionStart.push({
    hooks: [{ type: 'command', command: nodePath, args: [hookPath], timeout: 10 }],
  });
  hooks.SessionStart = sessionStart;

  const preToolUse = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  preToolUse.push({
    matcher: 'Workflow',
    hooks: [{ type: 'command', command: nodePath, args: [hookPath], timeout: 10 }],
  });
  hooks.PreToolUse = preToolUse;

  next.hooks = hooks;
  return next;
}

export function registerClaudeWorkflowHooks(home: string, nodePath: string = resolveNodePath()) {
  const settingsPath = path.join(home, '.claude', 'settings.json');
  const backupPath = `${settingsPath}.agent-delegation.bak`;
  const existed = fs.existsSync(settingsPath);
  let originalContent: string | null = null;
  let original: any = {};

  if (existed) {
    originalContent = fs.readFileSync(settingsPath, 'utf8');
    try {
      // Windows PowerShell 5.1 writes settings files with a BOM.
      original = JSON.parse(originalContent.replace(/^\uFEFF/, ''));
    } catch (e: any) {
      console.warn(`[WARN] Skipping ${settingsPath}: invalid JSON (${e.message})`);
      return;
    }
  }

  const updated = mergeWorkflowHooks(original, nodePath, workflowHookPath);
  const nextContent = JSON.stringify(updated, null, 2);

  if (originalContent !== null && originalContent === nextContent) {
    console.log(`[OK] Claude Code Workflow hooks (unchanged): ${settingsPath}`);
    return;
  }

  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  if (existed) {
    fs.copyFileSync(settingsPath, backupPath);
  }
  fs.writeFileSync(settingsPath, nextContent, 'utf8');
  console.log(`[OK] Claude Code Workflow hooks: ${settingsPath}`);
}

export function registerCodex(home: string, serverPath: string, nodePath: string = resolveNodePath()) {
  const configPath = path.join(home, '.codex', 'config.toml');
  if (fs.existsSync(configPath)) {
    const original = fs.readFileSync(configPath, 'utf8');
    const updated = updateCodexToml(original, nodePath, serverPath);
    if (updated !== original) {
      fs.writeFileSync(configPath, updated, 'utf8');
    }
    console.log(`[OK] Codex CLI: ${configPath}`);
  }
}

export function registerAll(nodePath: string = resolveNodePath()) {
  const home = os.homedir();
  const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

  console.log('=== Registering Agent Delegation MCP Server ===');
  console.log(`Node Path:   ${nodePath}`);
  console.log(`Server Path: ${serverIndexPath}\n`);

  registerAntigravityGlobal(home, serverIndexPath, nodePath);
  registerAntigravitySchemas(home);
  registerAntigravityPermissions(home);
  registerAntigravityUserSettings(appdata, serverIndexPath, nodePath);
  registerClaudeDesktop(appdata, serverIndexPath, nodePath);
  registerClaudeCli(home, serverIndexPath, nodePath);
  registerClaudeToolTimeout(home);
  registerClaudeWorkflowAgent(home);
  registerClaudeWorkflowHooks(home, nodePath);
  registerCodex(home, serverIndexPath, nodePath);

  console.log('\n=== All AI Client Registrations Complete! ===');
}

// Auto-run if executed directly
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  registerAll();
}
