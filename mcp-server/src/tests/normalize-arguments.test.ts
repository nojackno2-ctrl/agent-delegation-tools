import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeToolArguments, relaxAdvertisedSchema } from '../utils/normalize-arguments.js';

test('參數別名、明確欄位優先與等待時間限制', () => {
  assert.deepEqual(normalizeToolArguments('delegate_task', { task: 'a', provider: 'codex', wait_sec: 120 }), { task: 'a', provider: 'codex', prompt: 'a', agent: 'codex', wait_sec: 50 });
  assert.equal(normalizeToolArguments('invoke_codex', { task: 'a', prompt: 'b' }).prompt, 'b');
  assert.equal(normalizeToolArguments('delegate_parallel', { provider: 'agy', agent: 'codex', wait_sec: -1 }).agent, 'codex');
  assert.equal(normalizeToolArguments('get_job_result', { wait_sec: -1 }).wait_sec, 0);
});

test('公布的參數格式放寬但保留必要說明', () => {
  const schema = relaxAdvertisedSchema('invoke_codex', { required: ['prompt', 'work_dir'], properties: { prompt: { description: 'Instruction.' } } });
  assert.deepEqual(schema.required, ['work_dir']);
  assert.match(schema.properties.prompt.description, /^Required\./);
  const poll = relaxAdvertisedSchema('get_job_result', { properties: { wait_sec: { maximum: 50 } } });
  assert.equal(poll.properties.wait_sec.maximum, undefined);
  assert.match(poll.properties.wait_sec.description, /above 50.*clamped to 50/);
});
