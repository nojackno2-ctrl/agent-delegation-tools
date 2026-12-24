import * as fs from 'node:fs';
import * as path from 'node:path';
import { getLogsDir } from '../../core/logging.js';
import type { JobSnapshot } from './job-registry.js';

export class JobStore {
  private lastPrune = 0;
  constructor(private readonly dir = path.join(getLogsDir(), 'jobs')) {}

  private file(id: string): string | undefined {
    return /^[a-f0-9]{12}$/.test(id) ? path.join(this.dir, `${id}.json`) : undefined;
  }

  write(snapshot: JobSnapshot): void {
    const file = this.file(snapshot.job_id);
    if (!file) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 儲存失敗不影響工作。 */ }
  }

  read(id: string): JobSnapshot | undefined {
    const file = this.file(id);
    if (!file) return undefined;
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8')) as JobSnapshot;
      if (value.job_id !== id || typeof value.kind !== 'string' || !Array.isArray(value.usedAgents) ||
          !['running', 'cancelling', 'succeeded', 'incomplete', 'failed', 'cancelled', 'timed_out', 'interrupted'].includes(value.status)) return undefined;
      return value;
    } catch { return undefined; }
  }

  prune(): void {
    if (Date.now() - this.lastPrune < 3600000) return;
    this.lastPrune = Date.now();
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (!/^[a-f0-9]{12}\.json$/.test(name)) continue;
        const file = path.join(this.dir, name);
        try { if (Date.now() - fs.statSync(file).mtimeMs >= 7 * 86400000) fs.unlinkSync(file); } catch { /* 忽略競爭。 */ }
      }
    } catch { /* 目錄可能尚未建立。 */ }
  }
}
