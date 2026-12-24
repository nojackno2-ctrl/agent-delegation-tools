import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearExecutableCache, resolveCodexExecutable } from '../core/executables.js';

test('resolveCodexExecutable prefers a complete standalone install over a Desktop bundle', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-exe-'));
  const keys = ['USERPROFILE', 'LOCALAPPDATA', 'CODEX_HOME', 'CODEX_CLI_PATH'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const make = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['codex.exe', 'codex-code-mode-host.exe']) fs.writeFileSync(path.join(dir, f), '');
    return path.join(dir, 'codex.exe');
  };
  try {
    delete process.env.CODEX_HOME;
    delete process.env.CODEX_CLI_PATH;
    process.env.USERPROFILE = path.join(root, 'profile');
    process.env.LOCALAPPDATA = path.join(root, 'local');
    const desktop = make(path.join(root, 'local', 'OpenAI', 'Codex', 'bin', 'bundle'));
    const standalone = make(path.join(root, 'profile', '.codex', 'packages', 'standalone', 'current', 'bin'));
    clearExecutableCache();
    assert.equal(resolveCodexExecutable(), standalone);
    fs.unlinkSync(path.join(path.dirname(standalone), 'codex-code-mode-host.exe'));
    clearExecutableCache();
    assert.equal(resolveCodexExecutable(), desktop);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    clearExecutableCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
