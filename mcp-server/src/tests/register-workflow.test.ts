import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  externalWorkerSourcePath,
  mergeWorkflowHooks,
  registerClaudeWorkflowAgent,
  registerClaudeWorkflowHooks,
  workflowHookPath,
} from '../register.js';

function withTempHome(fn: (home: string) => void) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'adt-register-workflow-'));
  try {
    fn(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

describe('Claude Code Workflow registration', () => {
  const nodePath = '/usr/local/bin/node';
  const hookPath = 'D:/repo/skills/agent-delegation-tools/claude/workflow-hook.mjs';

  it('creates fresh settings with SessionStart and PreToolUse Workflow hooks', () => {
    withTempHome((home) => {
      registerClaudeWorkflowHooks(home, nodePath);
      const settingsPath = path.join(home, '.claude', 'settings.json');
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));

      assert.deepEqual(parsed.hooks.SessionStart, [
        { hooks: [{ type: 'command', command: nodePath, args: [workflowHookPath], timeout: 10 }] },
      ]);
      assert.deepEqual(parsed.hooks.PreToolUse, [
        {
          matcher: 'Workflow',
          hooks: [{ type: 'command', command: nodePath, args: [workflowHookPath], timeout: 10 }],
        },
      ]);
      assert.equal(fs.existsSync(`${settingsPath}.agent-delegation.bak`), false);
    });
  });

  it('preserves foreign hooks, groups, events, and settings without mutating input', () => {
    const input = {
      theme: 'dark',
      env: { KEEP: '1' },
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [
              { type: 'command', command: 'echo', args: ['hello'] },
              { type: 'command', command: 'node', args: ['/old/workflow-hook.mjs'], timeout: 5 },
            ],
          },
          {
            hooks: [{ type: 'command', command: '/old/path/workflow-hook.mjs' }],
          },
        ],
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] },
        ],
        Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }],
      },
    };
    const snapshot = JSON.stringify(input);

    const updated = mergeWorkflowHooks(input, nodePath, hookPath);

    assert.equal(JSON.stringify(input), snapshot);
    assert.equal(updated.theme, 'dark');
    assert.deepEqual(updated.env, { KEEP: '1' });
    assert.deepEqual(updated.hooks.Stop, [{ hooks: [{ type: 'command', command: 'notify.sh' }] }]);
    assert.deepEqual(updated.hooks.SessionStart, [
      { matcher: 'startup', hooks: [{ type: 'command', command: 'echo', args: ['hello'] }] },
      { hooks: [{ type: 'command', command: nodePath, args: [hookPath], timeout: 10 }] },
    ]);
    assert.deepEqual(updated.hooks.PreToolUse, [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] },
      {
        matcher: 'Workflow',
        hooks: [{ type: 'command', command: nodePath, args: [hookPath], timeout: 10 }],
      },
    ]);
  });

  it('is idempotent across repeated merges and registrations', () => {
    const once = mergeWorkflowHooks({}, nodePath, hookPath);
    const twice = mergeWorkflowHooks(once, nodePath, hookPath);
    assert.deepEqual(twice, once);

    withTempHome((home) => {
      registerClaudeWorkflowHooks(home, nodePath);
      const settingsPath = path.join(home, '.claude', 'settings.json');
      const first = fs.readFileSync(settingsPath, 'utf8');

      registerClaudeWorkflowHooks(home, nodePath);
      const second = fs.readFileSync(settingsPath, 'utf8');
      assert.equal(second, first);
      assert.equal(fs.existsSync(`${settingsPath}.agent-delegation.bak`), false);
    });
  });

  it('merges into existing settings (BOM included) and backs up the previous file', () => {
    withTempHome((home) => {
      const settingsPath = path.join(home, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      const raw = '\uFEFF' + JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify.sh' }] }] } });
      fs.writeFileSync(settingsPath, raw, 'utf8');

      registerClaudeWorkflowHooks(home, nodePath);

      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      assert.equal(parsed.theme, 'dark');
      assert.equal(parsed.hooks.Stop[0].hooks[0].command, 'notify.sh');
      assert.equal(parsed.hooks.PreToolUse[0].matcher, 'Workflow');
      assert.equal(fs.readFileSync(`${settingsPath}.agent-delegation.bak`, 'utf8'), raw);
    });
  });

  it('leaves invalid JSON settings untouched without creating a backup', () => {
    withTempHome((home) => {
      const settingsPath = path.join(home, '.claude', 'settings.json');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      const raw = '{ not valid json';
      fs.writeFileSync(settingsPath, raw, 'utf8');

      registerClaudeWorkflowHooks(home, nodePath);

      assert.equal(fs.readFileSync(settingsPath, 'utf8'), raw);
      assert.equal(fs.existsSync(`${settingsPath}.agent-delegation.bak`), false);
    });
  });

  it('copies external-worker.md into <home>/.claude/agents/', () => {
    withTempHome((home) => {
      registerClaudeWorkflowAgent(home);
      const targetPath = path.join(home, '.claude', 'agents', 'external-worker.md');
      assert.equal(fs.existsSync(targetPath), true);
      assert.equal(
        fs.readFileSync(targetPath, 'utf8'),
        fs.readFileSync(externalWorkerSourcePath, 'utf8')
      );
    });
  });
});
