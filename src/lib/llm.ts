/** JSON extraction helpers for LLM output. */

export function extractJson<T>(raw: string): T | null {
  if (!raw) return null;
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  try {
    return JSON.parse(s) as T;
  } catch {
    // fall through: model may have wrapped JSON in prose
  }
  const starts = [s.indexOf('{'), s.indexOf('[')].filter((i) => i >= 0);
  const ends = [s.lastIndexOf('}'), s.lastIndexOf(']')];
  if (starts.length && Math.max(...ends) > Math.min(...starts)) {
    try {
      return JSON.parse(s.slice(Math.min(...starts), Math.max(...ends) + 1)) as T;
    } catch {
      // give up
    }
  }
  return null;
}
