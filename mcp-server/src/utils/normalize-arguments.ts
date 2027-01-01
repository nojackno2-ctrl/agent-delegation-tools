export function normalizeToolArguments(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const result = { ...args };
  if ((name === 'delegate_task' || name.startsWith('invoke_')) && result.prompt === undefined && result.task !== undefined) result.prompt = result.task;
  if ((name === 'delegate_task' || name === 'delegate_parallel') && result.agent === undefined && result.provider !== undefined) result.agent = result.provider;
  if (typeof result.wait_sec === 'number') result.wait_sec = Math.max(0, Math.min(50, result.wait_sec));
  return result;
}

export function relaxAdvertisedSchema(name: string, schema: any): any {
  if ((name === 'delegate_task' || name.startsWith('invoke_')) && schema.properties?.prompt) {
    schema.required = (schema.required || []).filter((key: string) => key !== 'prompt');
    schema.properties.prompt.description = `Required. ${schema.properties.prompt.description || 'Task prompt.'}`;
  }
  // Advertised as required so the calling model always judges it; the server still accepts calls without it.
  if (name.startsWith('delegate_') && schema.properties?.difficulty) {
    schema.required = [...(schema.required || []), 'difficulty'];
  }
  if (name === 'get_job_result' && schema.properties?.wait_sec) {
    delete schema.properties.wait_sec.maximum;
    schema.properties.wait_sec.description = 'Values above 50 are clamped to 50 seconds.';
  }
  return schema;
}
