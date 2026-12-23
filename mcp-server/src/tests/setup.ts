import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

if (!process.env.AGENT_DELEGATION_LOG_DIR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delegation-test-'));
  process.env.AGENT_DELEGATION_LOG_DIR = dir;
  process.on('exit', () => { fs.rmSync(dir, { recursive: true, force: true }); });
}
