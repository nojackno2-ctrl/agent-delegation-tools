import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mcpServerRoot } from '../register.js';
import { buildDelegationPolicy } from '../index.js';

const packageDir = path.resolve(mcpServerRoot, '..', 'skills', 'agent-delegation-tools', 'claude');
const hookPath = path.join(packageDir, 'workflow-hook.mjs');
const guide = fs.readFileSync(path.join(packageDir, 'workflow-guide.md'), 'utf8');

function runHook(input: unknown): any {
  const res = spawnSync(process.execPath, [hookPath], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout ? JSON.parse(res.stdout) : null;
}

const workflow = (tool_input: Record<string, unknown>, cwd?: string) =>
  runHook({ hook_event_name: 'PreToolUse', tool_name: 'Workflow', tool_input, cwd });

const isDenied = (out: any) => out?.hookSpecificOutput?.permissionDecision === 'deny';

/** Evaluate the ext() helper exactly as published in the guide. */
function loadExt(agent: (prompt: string, opts: any) => Promise<any>, edit = (code: string) => code) {
  const code = edit(guide.match(/```js\n([\s\S]*?)```/)![1]);
  return new Function('agent', 'log', `${code}\nreturn ext;`)(agent, () => {}) as (p: string, o?: any) => Promise<any>;
}

describe('Workflow hook', () => {
  it('擋下只用 Claude 子代理的腳本並附上 ext()', () => {
    const out = workflow({ script: "await agent('x', { model: 'sonnet' })" });
    assert.ok(isDenied(out));
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /async function ext/);
  });

  it('放行用到外部 CLI、標註 single-provider、接續執行與沒有代理的腳本', () => {
    assert.equal(workflow({ script: "await agent('x', { agentType: 'external-worker' })" }), null);
    assert.equal(workflow({ script: "// single-provider: 只有裁決\nawait agent('x')" }), null);
    assert.equal(workflow({ script: "await agent('x')", resumeFromRunId: 'wf_abc123' }), null);
    assert.equal(workflow({ script: "log('x')" }), null);
    assert.equal(workflow({ name: 'saved-workflow' }), null);
  });

  it('擋下全部指定同一家的腳本，混用或不指定則放行', () => {
    const helper = guide.match(/```js\n([\s\S]*?)```/)![1];
    assert.ok(isDenied(workflow({ script: `${helper}\nawait ext('a', { prefer: 'codex' })\nawait ext('b', { prefer: 'codex' })` })));
    assert.equal(workflow({ script: `${helper}\nawait ext('a', { prefer: 'codex' })\nawait ext('b', { prefer: 'agy' })` }), null);
    assert.equal(workflow({ script: `${helper}\nawait ext('a', { prefer: 'codex' })\nawait ext('b')` }), null);
  });

  it('空白的 single-provider 註解不放行', () => {
    assert.ok(isDenied(workflow({ script: "// single-provider:\nawait agent('x')" })));
  });

  it('scriptPath 會讀檔判斷，讀不到就放行', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hook-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.js'), "await agent('x')");
      assert.ok(isDenied(workflow({ scriptPath: 'a.js' }, dir)));
      assert.equal(workflow({ scriptPath: 'missing.js' }, dir), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SessionStart 注入指引且不超過 hook 上限', () => {
    const out = runHook({ hook_event_name: 'SessionStart' });
    assert.equal(out.hookSpecificOutput.additionalContext, guide);
    assert.ok(guide.length < 10_000);
  });

  it('輸入損壞或其他工具一律放行', () => {
    assert.equal(runHook('not json'), null);
    assert.equal(runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }), null);
  });
});

describe('ext() 輔助函式', () => {
  const who = (opts: any) => opts.label.split(':')[0];
  const header = (prompt: string) => JSON.parse(prompt.split('\n')[0].slice(4));
  const ok = async (_p: string, opts: any) => (opts.agentType ? { ok: true, result: 'done' } : 'done');

  it('同時派出時 Codex、AGY 各拿一個，其餘由 Claude 並行', async () => {
    const calls: any[] = [];
    const ext = loadExt(async (prompt, opts) => (calls.push({ prompt, opts }), ok(prompt, opts)));
    const tasks = ['a', 'b', 'c', 'd', 'e', 'f'];
    const results = await Promise.all(tasks.map((task) => ext(task, { readOnly: true, workDir: 'D:/x' })));
    assert.deepEqual(results, tasks.map(() => 'done'));
    assert.deepEqual(calls.map((c) => who(c.opts)).sort(), ['agy', 'claude', 'claude', 'claude', 'claude', 'codex']);
    for (const c of calls) {
      if (who(c.opts) === 'claude') {
        assert.equal(c.opts.model, 'sonnet');
        assert.equal(c.opts.agentType, undefined);
        assert.match(c.prompt, /D:\/x/);
      } else {
        assert.equal(c.opts.agentType, 'external-worker');
        assert.deepEqual([header(c.prompt).agent, header(c.prompt).sandbox], [who(c.opts), 'read-only']);
      }
    }
  });

  it('外部 CLI 一空出來就接下一個等待中的任務，且不超過各家上限', async () => {
    const running: Record<string, number> = { codex: 0, agy: 0, claude: 0 };
    const peak = { ...running };
    const total = { ...running };
    const ext = loadExt(async (prompt, opts) => {
      const name = who(opts);
      peak[name] = Math.max(peak[name], ++running[name]);
      total[name]++;
      await new Promise((resolve) => setTimeout(resolve, name === 'claude' ? 60 : 5));
      running[name]--;
      return ok(prompt, opts);
    });
    const results = await Promise.all(Array.from({ length: 30 }, (_, n) => ext(`task ${n}`)));
    assert.ok(results.every((r) => r === 'done'));
    assert.deepEqual(peak, { codex: 1, agy: 1, claude: 12 });
    assert.ok(total.codex > 1 && total.agy > 1, JSON.stringify(total));
  });

  it('依序執行時 Codex 與 AGY 輪流，起點隨任務內容而定', async () => {
    const firsts = new Set<string>();
    for (const task of ['a', 'b']) {
      const order: string[] = [];
      const ext = loadExt(async (prompt, opts) => (order.push(who(opts)), ok(prompt, opts)));
      await ext(task);
      await ext(task);
      assert.deepEqual([...order].sort(), ['agy', 'codex']);
      firsts.add(order[0]);
    }
    assert.equal(firsts.size, 2);
  });

  it('SLOTS.claude 為 0 時完全不用 Claude', async () => {
    const seen: string[] = [];
    const ext = loadExt(async (_p, opts) => (seen.push(who(opts)), { ok: false, reason: 'exit 75' }), (code) =>
      code.replace('claude: 12', 'claude: 0'));
    assert.deepEqual(await Promise.all(['a', 'b', 'c'].map((task) => ext(task))), [null, null, null]);
    assert.ok(!seen.includes('claude'));
  });

  for (const [name, fail] of [
    ['回報失敗', async () => ({ ok: false, reason: 'exit 75' })],
    ['回傳 null', async () => null],
    ['丟出錯誤', async () => { throw new Error('agent type not found'); }],
  ] as [string, () => Promise<any>][]) {
    it(`外部${name}時由 Claude 接手並說明前情`, async () => {
      const calls: any[] = [];
      const ext = loadExt(async (prompt, opts) => (calls.push({ prompt, opts }), opts.agentType ? fail() : 'claude'));
      assert.equal(await ext('a', { prefer: 'agy' }), 'claude');
      assert.deepEqual(calls.map((c) => who(c.opts)), ['agy', 'claude']);
      assert.match(calls[1].prompt, /接手說明/);
    });
  }

  it('Claude 沒有結果時換外部接手，全部失敗回傳 null', async () => {
    const helped = loadExt(async (_p, opts) => (opts.agentType ? { ok: true, result: 'ext' } : null));
    assert.equal(await helped('a', { prefer: 'claude' }), 'ext');
    assert.equal(await loadExt(async () => null)('a', { prefer: 'claude' }), null);
  });
});

it('只有 Claude 主機的政策開頭帶 Workflow 規則', () => {
  const policy = buildDelegationPolicy('claude');
  assert.ok(policy.indexOf('external-worker') > 0 && policy.indexOf('external-worker') < 1000);
  assert.doesNotMatch(buildDelegationPolicy('agy'), /external-worker/);
  assert.doesNotMatch(buildDelegationPolicy('codex'), /external-worker/);
});
