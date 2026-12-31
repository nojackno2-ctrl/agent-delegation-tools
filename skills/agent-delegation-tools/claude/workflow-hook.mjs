#!/usr/bin/env node
// Claude Code hook: makes Workflow (Ultracode) scripts share work between Claude, AGY and Codex.
//   SessionStart            -> injects workflow-guide.md as context.
//   PreToolUse (Workflow)   -> denies a script whose work all goes to one provider.
// Fails open: any error lets the tool call through.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const guidePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'workflow-guide.md');

/** Name of the only provider a script uses, or null when the work is shared. */
export function singleProvider(script) {
  // Judge the script's own calls, not the ext() helper pasted into it.
  const body = script.replace(/async function ext\s*\([\s\S]*?\n\}/, '');
  if (!/\b(agent|ext)\s*\(/.test(body)) return null;
  if (!/external-worker/.test(script)) return 'claude';
  const calls = (body.match(/\bext\s*\(/g) ?? []).length;
  const pins = [...body.matchAll(/\bprefer:\s*['"`](\w+)/g)].map((match) => match[1]);
  return calls > 0 && pins.length >= calls && new Set(pins).size === 1 ? pins[0] : null;
}

export function decide(input, readFile = (file) => fs.readFileSync(file, 'utf8')) {
  const event = input?.hook_event_name;
  if (event === 'SessionStart') {
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: readFile(guidePath) } };
  }
  if (event !== 'PreToolUse' || input.tool_name !== 'Workflow') return null;

  const args = input.tool_input ?? {};
  // A resume must replay the script it started with; saved workflows are the user's own.
  if (args.resumeFromRunId) return null;
  let script = args.script;
  if (args.scriptPath) script = readFile(path.resolve(input.cwd || '.', args.scriptPath));
  if (typeof script !== 'string') return null;

  if (/\/\/[ \t]*single-provider:[ \t]*\S/.test(script)) return null;
  const only = singleProvider(script);
  if (!only) return null;

  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `這個 Workflow 的工作全部只由 ${only} 做。使用者的長期設定是三家分工、大量並行，AGY 與 Codex 有額度就不能閒著：把工作改用 ext() 派工（不要全部指定同一家），再重新呼叫 Workflow。` +
        '確實只適合一家時，加上註解「// single-provider: 原因」即可放行。\n\n' + readFile(guidePath),
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = decide(JSON.parse(fs.readFileSync(0, 'utf8')));
    if (result) process.stdout.write(JSON.stringify(result));
  } catch (error) {
    process.stderr.write(`workflow-hook: ${error?.message ?? error}\n`);
  }
}
