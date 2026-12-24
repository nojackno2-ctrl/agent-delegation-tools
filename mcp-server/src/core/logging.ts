import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

export const MAX_OUTPUT_CHARS = 20000;
export const RUN_LOG_RETENTION_MS = 14 * 86400000;

const PRUNE_INTERVAL_MS = 3600000;
// 只認得 writeRunLog 產生的檔名；log 資料夾可由使用者指定，不可誤刪其他檔案。
const RUN_LOG_NAME = /^[a-f0-9]{8}(-task-\d+)?(-r\d+)?-(agy|codex|claude)\.log$/;
let lastPrune = 0;

export function getLogsDir(): string {
  const configured = process.env.AGENT_DELEGATION_LOG_DIR;
  const dir = configured && path.isAbsolute(configured) ? configured : path.join(os.tmpdir(), 'agent-delegation-logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 刪除超過保留期限的執行 log，回傳刪除數量。 */
export function pruneRunLogs(dir = getLogsDir(), now = Date.now()): number {
  let removed = 0;
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!RUN_LOG_NAME.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < RUN_LOG_RETENTION_MS) continue;
      fs.unlinkSync(file);
      removed++;
    } catch { /* 檔案使用中，或已被其他伺服器行程刪除。 */ }
  }
  return removed;
}

export function writeRunLog(id: string, agent: string, stdout: string, stderr: string): string {
  const logDir = getLogsDir();
  const filename = `${id}-${agent}.log`;
  const filePath = path.join(logDir, filename);
  const content = [
    `=== AGENT: ${agent} ===`,
    `=== RUN ID: ${id} ===`,
    `=== TIMESTAMP: ${new Date().toISOString()} ===`,
    '=== STDOUT ===',
    stdout,
    '=== STDERR ===',
    stderr,
  ].join('\n');
  fs.writeFileSync(filePath, content, 'utf8');
  if (Date.now() - lastPrune >= PRUNE_INTERVAL_MS) {
    lastPrune = Date.now();
    pruneRunLogs(logDir);
  }
  return filePath;
}

export function capOutputTail(text: string, maxChars = MAX_OUTPUT_CHARS, logPath?: string): string {
  if (!text || text.length <= maxChars) return text;
  const tail = text.slice(-maxChars);
  const notice = logPath
    ? `[Output truncated to last ${maxChars} chars. Full log: ${logPath}]\n... `
    : `[Output truncated to last ${maxChars} chars]\n... `;
  return notice + tail;
}

export function truncateTail(text: string, maxChars = 1500): string {
  if (!text || text.length <= maxChars) return text;
  return text.slice(-maxChars);
}

export function generateRunId(): string {
  return randomBytes(4).toString('hex');
}
