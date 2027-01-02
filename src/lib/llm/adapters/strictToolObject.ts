// JSON.parse silently overwrites duplicate keys, so inspect the original key
// tokens (including escaped names) before accepting its result.
export function parseToolObject(
  source: string,
): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const scopes: Set<string>[] = [];
  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    const part = token[0];
    if (part === '{') scopes.push(new Set());
    else if (part === '}') scopes.pop();
    else if (part.endsWith(':')) {
      const key = JSON.parse(part.slice(0, -1));
      const scope = scopes[scopes.length - 1];
      if (
        scope.has(key) ||
        ['__proto__', 'constructor', 'prototype'].includes(key)
      )
        return null;
      scope.add(key);
    }
  }
  return value as Record<string, unknown>;
}
