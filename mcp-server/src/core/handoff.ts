import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { truncateTail } from './logging.js';
import type { AgentName, ExecutionResult } from './types.js';

const MAX_LISTED_FILES = 60;
const MAX_LISTED_COMMITS = 20;
const HANDOFF_REPORT_MAX_CHARS = 3000;

export interface WorkTrace {
  files: string[];
  commits: string[];
}

function git(workDir: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: workDir, timeout: 10_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? null : stdout)
    );
  });
}

function touchedSince(target: string, sinceMs: number): boolean {
  try {
    return fs.statSync(target).mtimeMs >= sinceMs;
  } catch {
    // Deleted: the folder that held it (or its nearest surviving parent) was modified instead.
    const parent = path.dirname(target);
    return parent !== target && touchedSince(parent, sinceMs);
  }
}

/** Uncommitted files and commits that appeared in work_dir since sinceMs; empty outside a git repository. */
export async function traceWorkSince(workDir: string | undefined, sinceMs: number): Promise<WorkTrace> {
  const none: WorkTrace = { files: [], commits: [] };
  if (!workDir) return none;
  const root = (await git(workDir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!root) return none;
  const [status, log] = await Promise.all([
    git(root, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']),
    git(root, ['log', '--oneline', `--since=${new Date(sinceMs).toISOString()}`, `-${MAX_LISTED_COMMITS}`]),
  ]);
  const files = (status ?? '')
    .split('\0')
    .filter((entry) => entry.length > 3)
    .map((entry) => entry.slice(3))
    .filter((file) => touchedSince(path.join(root, file), sinceMs));
  return { files, commits: (log ?? '').split('\n').filter(Boolean) };
}

/** What an interrupted agent leaves to its successor: saved work, last progress, full log. */
export function buildHandoffNote(
  agent: AgentName,
  reason: string,
  res: ExecutionResult,
  trace: WorkTrace,
  logPath?: string
): string {
  // Codex prints its progress on stderr and only the final message on stdout.
  const progress = truncateTail(((res.output ?? res.stdout) || res.stderr || '').trim(), HANDOFF_REPORT_MAX_CHARS);
  const files = trace.files.slice(0, MAX_LISTED_FILES).map((file) => `  - ${file}`);
  if (trace.files.length > files.length) files.push(`  - ... and ${trace.files.length - files.length} more`);
  return [
    `[${agent}] stopped after ${Math.round(res.durationMs / 1000)}s (${reason}).`,
    files.length > 0
      ? `Uncommitted files changed during its run (other workers in the same folder may own some):\n${files.join('\n')}`
      : 'No uncommitted file changes were detected.',
    ...(trace.commits.length > 0 ? [`Commits made during its run:\n${trace.commits.map((c) => `  - ${c}`).join('\n')}`] : []),
    `Its last output:\n${progress || '(none)'}`,
    ...(logPath ? [`Full log: ${logPath}`] : []),
  ].join('\n');
}
