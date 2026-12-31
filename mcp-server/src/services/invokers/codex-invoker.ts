import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { resolveCodexExecutable } from '../../core/executables.js';
import { spawnProcess } from '../../core/process.js';
import { DirectoryResolution, ensureAsciiDirectory } from '../../core/junction.js';
import { ExecutionResult, EXIT_CODES } from '../../core/types.js';
import { isQuotaExhausted } from '../../core/quota-signals.js';
import { DEFAULT_MODELS, DEFAULT_SANDBOX } from '../../core/defaults.js';

export interface InvokeCodexOptions {
  prompt: string;
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  model?: string;
  effort?: string;
  workDir?: string;
  addDirs?: string[];
  outFile?: string;
  timeoutSec?: number;
  signal?: AbortSignal;
  onProgress?: (agent: string, text?: string) => void;
  codexPath?: string;
  approveForMe?: boolean;
  ephemeral?: boolean;
  /** Resume an existing Codex session thread using `codex exec resume <id>`. */
  resumeSessionId?: string;
  /** Pre-resolved ASCII directory owned by the caller (kept alive across rounds). */
  directoryResolution?: DirectoryResolution;
}

const MAX_PROMPT_ARG_CHARS = 16_000;
const SESSION_ID_RE = /^\s*session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/im;
const RESUME_PREWORK_FAILURE_RE =
  /(?:(?:no rollout found|could not find)\b.{0,40}\b(?:thread|session|conversation)|(?:session|thread|conversation)(?:\s+id)?\b.{0,40}\b(?:not found|does not exist|missing|no such|unknown|invalid)|(?:unexpected|unknown|unrecognized|unsupported|invalid)\s+(?:argument|option|flag))/i;

export function parseCodexSessionId(stderr: string): string | undefined {
  if (!stderr) return undefined;
  const match = stderr.match(SESSION_ID_RE);
  return match ? match[1] : undefined;
}

/**
 * True when a `codex exec resume` call failed before doing any work (for example,
 * session not found or unsupported option), rather than a quota/auth/environment error
 * or a failure after commands ran.
 */
export function isCodexResumePreWorkFailure(result: ExecutionResult): boolean {
  if (result.exitCode === EXIT_CODES.SUCCESS || result.cancelled || result.timedOut) return false;
  if (
    [EXIT_CODES.QUOTA_EXCEEDED, EXIT_CODES.CONFIG_AUTH_ERROR, EXIT_CODES.ENVIRONMENT_FAILURE].includes(
      result.exitCode as 10 | 78 | 79
    )
  ) {
    return false;
  }
  const combined = `${result.stderr || ''}\n${result.output || ''}`;
  if (/^\s*succeeded in \d+ms:/im.test(`${result.stdout || ''}\n${combined}`)) return false;
  return RESUME_PREWORK_FAILURE_RE.test(combined);
}

const ENVIRONMENT_SIGNATURE = 'helper_unknown_error|setup refresh had errors|Failed to create unified exec process|windows sandbox failed';

/**
 * Reports a stall when Codex is still retrying `seconds` after its first
 * "waiting for network" line and has not started working. Decided only when
 * another retry line arrives, never by a timer: after the network recovers, a
 * model can think silently for minutes and must not be killed.
 */
export class NetworkStallDetector {
  private buffers = new Map<string, string>();
  private waitingSince?: number;
  private seenNetwork = false;
  private finished = false;
  constructor(
    private readonly seconds: number,
    private readonly onStall: () => void,
    private readonly now: () => number = Date.now
  ) {}
  write(stream: string, chunk: string): void {
    if (this.finished || this.seconds <= 0) return;
    const lines = ((this.buffers.get(stream) || '') + chunk).split(/\r?\n/);
    this.buffers.set(stream, lines.pop() || '');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const network = /failed to connect to Responses WebSocket|^ERROR: Reconnecting\.\.\.|Falling back from WebSockets to HTTPS transport/.test(line);
      if (line === 'codex' || line === 'exec' || (this.seenNetwork && !network)) {
        this.finished = true;
        return;
      }
      if (network) this.seenNetwork = true;
      if (!/^ERROR: Reconnecting\.\.\. waiting for network/.test(line)) continue;
      this.waitingSince ??= this.now();
      if (this.now() - this.waitingSince >= this.seconds * 1000) {
        this.finished = true;
        this.onStall();
        return;
      }
    }
  }
}

/**
 * True only when Codex itself reports that its execution environment failed:
 * a signature that starts a line or sits in its exec_command router error, and no
 * command in the transcript ever succeeded. Matching anywhere would misfire on file
 * contents Codex printed (e.g. a handoff note quoting these strings).
 */
export function isCodexEnvironmentFailure(transcript: string): boolean {
  if (/^\s*succeeded in \d+ms:/im.test(transcript)) return false;
  return new RegExp(`^\\s*(?:${ENVIRONMENT_SIGNATURE})|exec_command failed:.*(?:${ENVIRONMENT_SIGNATURE})`, 'im').test(transcript);
}

export async function invokeCodex(options: InvokeCodexOptions): Promise<ExecutionResult> {
  if (options.signal?.aborted) return { exitCode: EXIT_CODES.CANCELLED, stdout: '', stderr: 'Invocation cancelled.', durationMs: 0, cancelled: true };
  options.onProgress?.('codex');
  let executable: string;
  try {
    executable = resolveCodexExecutable(options.codexPath);
  } catch (err: any) {
    return {
      exitCode: EXIT_CODES.CONFIG_AUTH_ERROR,
      stdout: '',
      stderr: err.message,
      durationMs: 0,
    };
  }

  const sandbox = options.sandbox || DEFAULT_SANDBOX;
  const targetDir = options.workDir || process.cwd();
  const effectiveModel = options.model || DEFAULT_MODELS.codex.model;
  const effectiveEffort = options.effort || DEFAULT_MODELS.codex.effort;

  // Resolve ASCII directory via Junction if path contains non-ASCII characters.
  // When caller supplies directoryResolution, caller owns its lifecycle across rounds.
  const ownDirResolution = !options.directoryResolution;
  const dirResolution = options.directoryResolution ?? ensureAsciiDirectory(targetDir);
  const dirResolutions: DirectoryResolution[] = ownDirResolution ? [dirResolution] : [];

  const tempOutFile =
    options.outFile ||
    path.join(os.tmpdir(), `mcp-codex-out-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.txt`);

  const isResume = Boolean(options.resumeSessionId);
  const useAutomaticApproval = !isResume && options.approveForMe !== false && sandbox === 'workspace-write';
  const controller = new AbortController();
  const abortFromUser = () => controller.abort();
  options.signal?.addEventListener('abort', abortFromUser, { once: true });
  if (options.signal?.aborted) controller.abort();
  const configuredStall = Number(process.env.AGENT_DELEGATION_NETWORK_STALL_SEC ?? 90);
  const stallSeconds = Number.isFinite(configuredStall) && configuredStall >= 0 ? configuredStall : 90;
  let stalled = false;
  const detector = new NetworkStallDetector(stallSeconds, () => { stalled = true; controller.abort(); });

  // `codex exec resume` only accepts a subset of flags (no --cd, --sandbox,
  // --approve-for-me, --add-dir, or --color). It relies on process cwd and -c sandbox_mode.
  const args: string[] = isResume
    ? [
        'exec',
        'resume',
        options.resumeSessionId!,
        '--skip-git-repo-check',
        '-m',
        effectiveModel,
        '-c',
        `model_reasoning_effort="${effectiveEffort}"`,
        '-c',
        `sandbox_mode="${sandbox}"`,
        '-o',
        tempOutFile,
      ]
    : [
        'exec',
        '--cd',
        dirResolution.effectivePath,
        '--color',
        'never',
        '--skip-git-repo-check',
        '--output-last-message',
        tempOutFile,
        '-m',
        effectiveModel,
        '-c',
        `model_reasoning_effort="${effectiveEffort}"`,
      ];
  if (options.ephemeral !== false) args.push('--ephemeral');

  // Current Codex CLI makes --approve-for-me imply workspace-write and rejects
  // combining it with an explicit --sandbox value. Read-only and explicitly
  // approval-disabled runs keep the direct sandbox flag.
  if (!isResume) {
    if (useAutomaticApproval) {
      args.push('--approve-for-me');
    } else {
      args.push('--sandbox', sandbox);
    }
  }

  try {
    if (!isResume && options.addDirs) {
      for (const d of options.addDirs) {
        if (d) {
          const asciiAddDir = ensureAsciiDirectory(d);
          dirResolutions.push(asciiAddDir);
          args.push('--add-dir', asciiAddDir.effectivePath);
        }
      }
    }

    // Pass prompt to exec / exec resume
    // Windows caps a command line at 32,767 characters; long prompts (hand-offs add up) go over stdin.
    const promptOverStdin = options.prompt.length > MAX_PROMPT_ARG_CHARS;
    args.push(promptOverStdin ? '-' : options.prompt);

    // 0/undefined = no limit: long-running subagents are left to finish.
    const timeoutMs = (options.timeoutSec ?? 0) * 1000;

    const result = await spawnProcess({
      executable,
      args,
      cwd: dirResolution.effectivePath,
      timeoutMs,
      ...(promptOverStdin ? { stdinString: options.prompt } : {}),
      signal: controller.signal,
      onStdout: text => { detector.write('stdout', text); options.onProgress?.('codex', text); },
      onStderr: text => { detector.write('stderr', text); options.onProgress?.('codex', text); },
    });

    const sessionId = parseCodexSessionId(result.stderr);
    const sessionField = sessionId ? { sessionId } : {};

    let output = '';
    if (fs.existsSync(tempOutFile)) {
      try {
        output = fs.readFileSync(tempOutFile, 'utf8');
      } catch {
        // ignore
      }
    }

    if (!output.trim()) {
      output = result.stdout;
    }

    if (stalled && result.cancelled && !options.signal?.aborted && !result.timedOut) {
      const { cancelled: _cancelled, timedOut: _timedOut, ...rest } = result;
      return { ...rest, ...sessionField, exitCode: EXIT_CODES.ENVIRONMENT_FAILURE, output: output.trim(), stderr: `Codex could not reach its API endpoint for at least ${stallSeconds}s (Exit 79). Check the network and openai_base_url in ~/.codex/config.toml.\n${result.stderr}` };
    }

    // Codex can exit zero after its execution environment failed to start.
    if (!result.cancelled && !result.timedOut && isCodexEnvironmentFailure(result.stdout + '\n' + result.stderr + '\n' + output)) {
      return { ...result, ...sessionField, exitCode: EXIT_CODES.ENVIRONMENT_FAILURE, output: output.trim() };
    }

    if (result.cancelled || result.timedOut) return { ...result, ...sessionField, output: output.trim() };

    // Usage-limit exits must map to Exit 10 so the dispatcher marks Codex depleted and fails over.
    if (result.exitCode !== 0 && isQuotaExhausted(result.stdout + '\n' + result.stderr + '\n' + output)) {
      return {
        ...result,
        ...sessionField,
        exitCode: EXIT_CODES.QUOTA_EXCEEDED,
        output: output.trim(),
        stderr: `Codex usage limit reached (Exit 10):\n${result.stderr || output}`,
      };
    }

    // Login check
    if (/login|sign in|auth required|not authenticated/i.test(result.stderr + output) && result.exitCode !== 0) {
      return {
        ...result,
        ...sessionField,
        exitCode: EXIT_CODES.CONFIG_AUTH_ERROR,
        output: output.trim(),
        stderr: `Codex authentication required (Exit 78):\n${result.stderr || output}`,
      };
    }

    return {
      ...result,
      ...sessionField,
      output: output.trim(),
    };
  } finally {
    options.signal?.removeEventListener('abort', abortFromUser);
    if (!options.outFile && fs.existsSync(tempOutFile)) {
      try {
        fs.unlinkSync(tempOutFile);
      } catch {
        // ignore
      }
    }
    for (const res of dirResolutions) {
      res.cleanup();
    }
  }
}
