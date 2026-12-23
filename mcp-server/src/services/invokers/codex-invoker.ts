import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { resolveCodexExecutable } from '../../core/executables.js';
import { spawnProcess } from '../../core/process.js';
import { ensureAsciiDirectory } from '../../core/junction.js';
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

  // Resolve ASCII directory via Junction if path contains non-ASCII characters
  const dirResolutions = [ensureAsciiDirectory(targetDir)];
  const dirResolution = dirResolutions[0];

  const tempOutFile =
    options.outFile ||
    path.join(os.tmpdir(), `mcp-codex-out-${Date.now()}-${Math.random().toString(36).substring(2, 8)}.txt`);

  const useAutomaticApproval = options.approveForMe !== false && sandbox === 'workspace-write';
  const controller = new AbortController();
  const abortFromUser = () => controller.abort();
  options.signal?.addEventListener('abort', abortFromUser, { once: true });
  if (options.signal?.aborted) controller.abort();
  const configuredStall = Number(process.env.AGENT_DELEGATION_NETWORK_STALL_SEC ?? 90);
  const stallSeconds = Number.isFinite(configuredStall) && configuredStall >= 0 ? configuredStall : 90;
  let stalled = false;
  const detector = new NetworkStallDetector(stallSeconds, () => { stalled = true; controller.abort(); });
  const args: string[] = [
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
  if (useAutomaticApproval) {
    args.push('--approve-for-me');
  } else {
    args.push('--sandbox', sandbox);
  }

  try {
    if (options.addDirs) {
      for (const d of options.addDirs) {
        if (d) {
          const asciiAddDir = ensureAsciiDirectory(d);
          dirResolutions.push(asciiAddDir);
          args.push('--add-dir', asciiAddDir.effectivePath);
        }
      }
    }

    // Pass prompt to exec
    args.push(options.prompt);

    // 0/undefined = no limit: long-running subagents are left to finish.
    const timeoutMs = (options.timeoutSec ?? 0) * 1000;

    const result = await spawnProcess({
      executable,
      args,
      cwd: dirResolution.effectivePath,
      timeoutMs,
      signal: controller.signal,
      onStdout: text => { detector.write('stdout', text); options.onProgress?.('codex', text); },
      onStderr: text => { detector.write('stderr', text); options.onProgress?.('codex', text); },
    });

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
      return { ...rest, exitCode: EXIT_CODES.ENVIRONMENT_FAILURE, output: output.trim(), stderr: `Codex could not reach its API endpoint for at least ${stallSeconds}s (Exit 79). Check the network and openai_base_url in ~/.codex/config.toml.\n${result.stderr}` };
    }

    // Codex can exit zero after its execution environment failed to start.
    if (!result.cancelled && !result.timedOut && isCodexEnvironmentFailure(result.stdout + '\n' + result.stderr + '\n' + output)) {
      return { ...result, exitCode: EXIT_CODES.ENVIRONMENT_FAILURE, output: output.trim() };
    }

    if (result.cancelled || result.timedOut) return { ...result, output: output.trim() };

    // Usage-limit exits must map to Exit 10 so the dispatcher marks Codex depleted and fails over.
    if (result.exitCode !== 0 && isQuotaExhausted(result.stdout + '\n' + result.stderr + '\n' + output)) {
      return {
        ...result,
        exitCode: EXIT_CODES.QUOTA_EXCEEDED,
        output: output.trim(),
        stderr: `Codex usage limit reached (Exit 10):\n${result.stderr || output}`,
      };
    }

    // Login check
    if (/login|sign in|auth required|not authenticated/i.test(result.stderr + output) && result.exitCode !== 0) {
      return {
        ...result,
        exitCode: EXIT_CODES.CONFIG_AUTH_ERROR,
        output: output.trim(),
        stderr: `Codex authentication required (Exit 78):\n${result.stderr || output}`,
      };
    }

    return {
      ...result,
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
