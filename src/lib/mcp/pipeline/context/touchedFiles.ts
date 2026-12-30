import type { Message as LlmMessage } from '@/lib/llm/types';

/**
 * Mechanical extraction of file paths from tool-call arguments.
 *
 * The summary prompt never sees or manages this list - the model keeps writing
 * prose; the list is collected here from the tool calls themselves and only
 * stored on the checkpoint and injected next to the summary. Keys are matched
 * case-insensitively against the common spellings tool schemas use for paths.
 *
 * Tool arguments are untrusted model output, so every collected value passes
 * through `trustedPath` first: values carrying control characters, markup,
 * URLs, comments or source-code punctuation are dropped instead of being
 * injected back into a prompt. The same check guards stored checkpoint lists
 * merged in later.
 */

/** Tool-call argument keys treated as path carriers. */
const PATH_KEYS = new Set([
  'path',
  'file',
  'filepath',
  'file_path',
  'paths',
  'files',
  'filenames',
  'directory',
  'dir',
  'cwd',
  'target',
  'source',
  'destination',
]);

/** Caps shared with the checkpoint wiring: newest entries win, oldest trimmed first. */
export const MAX_TOUCHED_FILES = 120;
export const MAX_TOUCHED_FILES_CHARS = 6000;

/**
 * Recursion bound for walking args and path-carrier values. Tool schemas nest
 * at most a few levels; anything deeper is either adversarial or not a path.
 */
const MAX_WALK_DEPTH = 6;

/** Root-level files a tool may legitimately reference without any separator. */
const ROOT_FILENAMES = new Set([
  'readme',
  'readme.md',
  'license',
  'license.md',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.toml',
  'go.mod',
  'makefile',
  'dockerfile',
  'requirements.txt',
  '.gitignore',
  '.gitattributes',
  '.env',
  '.npmrc',
  '.nvmrc',
  '.editorconfig',
  '.prettierrc',
]);

/** Known dotfiles such as `.env.local` or `.config.yaml`. */
const DOTFILE = /^\.[A-Za-z][A-Za-z0-9._-]{0,40}$/;
const URL_SCHEME = /:\/\//;
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const MARKUP_CHARS = /[<>]/;
/** Punctuation that never belongs in a path but is common in source code. */
const CODE_CHARS = /["'`;{}=|]|\s[\/\\]|[\/\\]\s/;
const COMMENT_PREFIXES = ['//', '#', '--'];

/**
 * Returns the trimmed value when it is a trustworthy path, or null when it is
 * not. A value qualifies by carrying a path separator (Windows or Unix) or by
 * being a plausible root filename / dotfile; everything else - URLs, comments,
 * markup, control characters, code fragments - is rejected.
 */
function trustedPath(value: string): string | null {
  if (typeof value !== 'string' || CONTROL_CHARS.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (MARKUP_CHARS.test(trimmed) || CODE_CHARS.test(trimmed)) return null;
  if (URL_SCHEME.test(trimmed) || trimmed.startsWith('www.')) return null;
  if (COMMENT_PREFIXES.some((prefix) => trimmed.startsWith(prefix)))
    return null;
  if (trimmed.includes('/') || trimmed.includes('\\')) return trimmed;
  if (ROOT_FILENAMES.has(trimmed.toLowerCase()) || DOTFILE.test(trimmed))
    return trimmed;
  return null;
}

/** A path key applies to strings in its array, never to arbitrary object fields. */
function walk(value: unknown, out: string[], depth = 0, pathKey = false): void {
  if (depth > MAX_WALK_DEPTH || value == null) return;
  if (typeof value === 'string' && pathKey) {
    const path = trustedPath(value);
    if (path) out.push(path);
  } else if (Array.isArray(value)) {
    for (const item of value) walk(item, out, depth + 1, pathKey);
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const carrier = PATH_KEYS.has(key.toLowerCase());
      if (!pathKey || carrier) walk(item, out, depth + 1, carrier);
    }
  }
}

/** Deduplicates preserving first-seen order, then applies the entry and character caps. */
function capTouchedFiles(files: string[]): string[] {
  const recent = files.slice(-MAX_TOUCHED_FILES);
  const kept: string[] = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const entry = recent[i];
    if (total + entry.length > MAX_TOUCHED_FILES_CHARS) break;
    kept.unshift(entry);
    total += entry.length;
  }
  return kept;
}

/**
 * Merges lists (earlier lists first), deduplicating and applying the same
 * caps. Stored checkpoint lists are untrusted input too: every entry passes
 * through the same path filter before it is kept.
 */
export function mergeTouchedFiles(...lists: string[][]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of lists) {
    for (const file of list) {
      const trusted = trustedPath(file);
      if (!trusted || seen.has(trusted)) continue;
      seen.add(trusted);
      merged.push(trusted);
    }
  }
  return capTouchedFiles(merged);
}

export function extractTouchedFiles(messages: LlmMessage[]): string[] {
  const collected: string[] = [];
  for (const message of messages) {
    for (const call of message.tool_calls || []) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(call.function?.arguments ?? '');
      } catch {
        // A malformed arguments string is skipped; it is not a path source.
        continue;
      }
      walk(parsed, collected);
    }
  }
  return capTouchedFiles([...new Set(collected)]);
}

/**
 * Extracts trustworthy paths from an already-parsed tool-argument object
 * (e.g. a `toolCard.args`), using the same key matching, filtering,
 * deduplication and caps as `extractTouchedFiles`.
 */
export function extractToolArgumentFiles(args: unknown): string[] {
  const collected: string[] = [];
  walk(args, collected);
  return capTouchedFiles([...new Set(collected)]);
}
