import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pruneRunLogs, RUN_LOG_RETENTION_MS, writeRunLog } from '../core/logging.js';

function withDir(run: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-log-test-'));
  try { run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function touch(file: string, ageMs: number) {
  fs.writeFileSync(file, 'x');
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
}

const OLD = RUN_LOG_RETENTION_MS + 60000;

test('只刪除過期且由本工具產生的執行 log', () => withDir(dir => {
  const expired = ['0123abcd-codex.log', '0123abcd-task-12-agy.log', 'ffffffff-claude.log'];
  const kept = ['notes.log', '0123abcd-other.log', '0123abcd-codex.log.bak', '0123abcde-codex.log', 'x-0123abcd-codex.log'];
  for (const name of [...expired, ...kept]) touch(path.join(dir, name), OLD);
  touch(path.join(dir, 'aaaaaaaa-codex.log'), RUN_LOG_RETENTION_MS - 60000);
  fs.mkdirSync(path.join(dir, 'bbbbbbbb-codex.log'));
  fs.utimesSync(path.join(dir, 'bbbbbbbb-codex.log'), 0, 0);
  fs.mkdirSync(path.join(dir, 'jobs'));
  touch(path.join(dir, 'jobs', '0123abcd-codex.log'), OLD);

  assert.equal(pruneRunLogs(dir), expired.length);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, 'aaaaaaaa-codex.log', 'bbbbbbbb-codex.log', 'jobs'].sort());
  assert.deepEqual(fs.readdirSync(path.join(dir, 'jobs')), ['0123abcd-codex.log']);
}));

test('資料夾不存在時不會拋錯', () => withDir(dir => {
  assert.equal(pruneRunLogs(path.join(dir, 'missing')), 0);
}));

test('寫入新 log 時清除過期檔案，一小時內不重複掃描', () => withDir(dir => {
  const previous = process.env.AGENT_DELEGATION_LOG_DIR;
  process.env.AGENT_DELEGATION_LOG_DIR = dir;
  try {
    const old = path.join(dir, '0123abcd-codex.log');
    touch(old, OLD);
    const written = writeRunLog('11111111', 'codex', '輸出', '');
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(written), true);
    touch(old, OLD);
    writeRunLog('22222222', 'codex', '輸出', '');
    assert.equal(fs.existsSync(old), true);
  } finally {
    if (previous === undefined) delete process.env.AGENT_DELEGATION_LOG_DIR;
    else process.env.AGENT_DELEGATION_LOG_DIR = previous;
  }
}));
