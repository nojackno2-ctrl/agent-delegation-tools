import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JobStore } from '../services/jobs/job-store.js';
import { JobRegistry } from '../services/jobs/job-registry.js';

test('工作結果可由另一個登記器讀取，無效識別碼不會存取檔案', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-store-test-'));
  try {
    const store = new JobStore(dir);
    const first = new JobRegistry(50, 3600000, store);
    const second = new JobRegistry(50, 3600000, store);
    const job = first.start('test', async () => ({ exitCode: 0, result: '完成' }));
    await first.wait(job.job_id, 1);
    assert.equal(second.get(job.job_id)?.result, '完成');
    assert.equal(second.get('../invalid'), undefined);
    fs.writeFileSync(path.join(dir, 'aaaaaaaaaaaa.json'), '{');
    assert.equal(second.get('aaaaaaaaaaaa'), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
