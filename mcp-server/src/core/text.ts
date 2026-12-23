/** Last maxChars UTF-16 units of text, never starting in the middle of a surrogate pair. */
export function sliceTailSafe(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let start = text.length - maxChars;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start++;
  return text.slice(start);
}

export function stripControlAndAnsi(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

export function extractLastLine(text: string, maxChars = 160): string | undefined {
  const lines = stripControlAndAnsi(text).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed) return sliceTailSafe(trimmed, maxChars);
  }
  return undefined;
}

/**
 * Bounded activity tail. Streaming agents emit fragments of a few characters, so
 * the last line has to be read from the accumulated tail, not from one chunk.
 */
export function appendTail(previous: string, chunk: string, maxChars = 600): string {
  return sliceTailSafe(previous + chunk, maxChars);
}
