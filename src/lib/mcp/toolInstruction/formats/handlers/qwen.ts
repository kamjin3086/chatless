/**
 * Conservative decoder for the Qwen XML tool-call envelope:
 *
 *   <tool_call>
 *   <function=server__tool>
 *   <parameter=name>value</parameter>
 *   </function>
 *   </tool_call>
 *
 * Structural scanning uses indexOf/startsWith only (linear, no backtracking).
 * Values are kept exactly as written except for one leading and one
 * trailing LF or CRLF, which are removed from each parameter value.
 * Non-string values are accepted only when the catalog schema explicitly
 * declares `integer`, `number` or `boolean` and the literal validates
 * strictly. Any ambiguity returns null rather than guessing.
 *
 * The hybrid prompt-only form uses `function=use_mcp_tool` with exactly
 * `server_name`, `tool_name` and a JSON-object `arguments` parameter, and
 * is resolved against the same `server__tool` catalog entries.
 */

export interface QwenCatalogEntry {
  name: string;
  parameters?: unknown;
}

export interface DecodedQwenCall {
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

import { parseToolObject } from '@/lib/llm/adapters/strictToolObject';

const OPEN_TOOL_CALL = '<tool_call>';
const CLOSE_TOOL_CALL = '</tool_call>';
const OPEN_FUNCTION = '<function=';
const CLOSE_FUNCTION = '</function>';
const OPEN_PARAMETER = '<parameter=';
const CLOSE_PARAMETER = '</parameter>';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function skipWhitespace(text: string, pos: number): number {
  let p = pos;
  while (p < text.length && isWhitespace(text[p])) p += 1;
  return p;
}

function stripOneEnvelopeLine(text: string, atStart: boolean): string {
  if (atStart) {
    if (text.startsWith('\r\n')) return text.slice(2);
    if (text.startsWith('\n')) return text.slice(1);
    return text;
  }
  if (text.endsWith('\r\n')) return text.slice(0, -2);
  if (text.endsWith('\n')) return text.slice(0, -1);
  return text;
}

function isSafeParameterName(name: string): boolean {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return false;
  return name !== '__proto__' && name !== 'constructor' && name !== 'prototype';
}

function isSafeQualifiedName(name: string): boolean {
  // lastIndexOf also catches overlapping separators in a___b.
  const first = name.indexOf('__');
  return (
    first > 0 &&
    first + 2 < name.length &&
    first === name.lastIndexOf('__') &&
    /^[\w.-]+$/.test(name)
  );
}

const STRUCTURAL_TAG_PREFIXES = [
  '<tool_call',
  '</tool_call',
  '<function',
  '</function',
  '<parameter',
  '</parameter',
];

function valueHasNestedTag(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '\0') return true;
    if (
      value[i] === '<' &&
      STRUCTURAL_TAG_PREFIXES.some((prefix) => value.startsWith(prefix, i))
    ) {
      return true;
    }
  }
  return false;
}

// Strict integer literal: -?(0|[1-9][0-9]*), safe range only.
const INTEGER_LITERAL = /^-?(0|[1-9][0-9]*)$/;
function parseIntegerLiteral(raw: string): number | null {
  if (!INTEGER_LITERAL.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

// Strict JSON number literal, finite only.
const NUMBER_LITERAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;
function parseNumberLiteral(raw: string): number | null {
  if (!NUMBER_LITERAL.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

const HYBRID_FUNCTION = 'use_mcp_tool';
const HYBRID_PARAMETERS = ['server_name', 'tool_name', 'arguments'] as const;

function isSafeServerOrToolName(name: string): boolean {
  return name.length > 0 && /^[\w.-]+$/.test(name);
}

function findCatalogEntry(
  catalog: readonly QwenCatalogEntry[],
  qualified: string,
): QwenCatalogEntry | null {
  let matched: QwenCatalogEntry | null = null;
  for (const entry of catalog) {
    if (
      entry !== null &&
      typeof entry === 'object' &&
      typeof entry.name === 'string' &&
      entry.name === qualified
    ) {
      if (matched !== null) return null; // duplicate catalog entry: ambiguous
      matched = entry;
    }
  }
  return matched;
}

function jsonValueMatches(
  schema: Record<string, unknown>,
  value: unknown,
): boolean {
  switch (schema.type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

function schemaParts(
  matched: QwenCatalogEntry,
): { properties: Record<string, unknown>; required: string[] } | null {
  const parameters = matched.parameters;
  if (!isPlainObject(parameters) || !isPlainObject(parameters.properties))
    return null;
  if ('type' in parameters && parameters.type !== 'object') return null;
  const properties = parameters.properties;
  const required: string[] = [];
  if ('required' in parameters && parameters.required !== undefined) {
    if (!Array.isArray(parameters.required)) return null;
    for (const entry of parameters.required) {
      if (typeof entry !== 'string' || !isSafeParameterName(entry)) return null;
      if (!isPlainObject(properties[entry])) return null;
      if (required.includes(entry)) return null;
      required.push(entry);
    }
  }
  return { properties, required };
}

function convertValue(
  schema: Record<string, unknown>,
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  const type = schema.type;
  if (type === 'string') return { ok: true, value: raw };
  if (type === 'integer') {
    const value = parseIntegerLiteral(raw);
    return value === null ? { ok: false } : { ok: true, value };
  }
  if (type === 'number') {
    const value = parseNumberLiteral(raw);
    return value === null ? { ok: false } : { ok: true, value };
  }
  if (type === 'boolean') {
    if (raw === 'true') return { ok: true, value: true };
    if (raw === 'false') return { ok: true, value: false };
    return { ok: false };
  }
  return { ok: false };
}

export function decodeQwenCall(
  raw: string,
  catalog: readonly QwenCatalogEntry[],
): DecodedQwenCall | null {
  if (typeof raw !== 'string' || !Array.isArray(catalog)) return null;

  const text = stripOneEnvelopeLine(stripOneEnvelopeLine(raw, true), false);

  if (!text.startsWith(OPEN_TOOL_CALL)) return null;
  let pos = skipWhitespace(text, OPEN_TOOL_CALL.length);
  if (!text.startsWith(OPEN_FUNCTION, pos)) return null;

  const nameEnd = text.indexOf('>', pos + OPEN_FUNCTION.length);
  if (nameEnd === -1) return null;
  const qualified = text.slice(pos + OPEN_FUNCTION.length, nameEnd);
  const isHybrid = qualified === HYBRID_FUNCTION;
  if (!isHybrid && !isSafeQualifiedName(qualified)) return null;

  const rawParams: { name: string; value: string }[] = [];
  const seen = new Set<string>();
  pos = nameEnd + 1;
  for (;;) {
    pos = skipWhitespace(text, pos);
    if (text.startsWith(CLOSE_FUNCTION, pos)) {
      pos += CLOSE_FUNCTION.length;
      break;
    }
    if (!text.startsWith(OPEN_PARAMETER, pos)) return null;
    const paramNameEnd = text.indexOf('>', pos + OPEN_PARAMETER.length);
    if (paramNameEnd === -1) return null;
    const paramName = text.slice(pos + OPEN_PARAMETER.length, paramNameEnd);
    if (!isSafeParameterName(paramName) || seen.has(paramName)) return null;
    seen.add(paramName);
    const valueStart = paramNameEnd + 1;
    const valueEnd = text.indexOf(CLOSE_PARAMETER, valueStart);
    if (valueEnd === -1) return null;
    const value = stripOneEnvelopeLine(
      stripOneEnvelopeLine(text.slice(valueStart, valueEnd), true),
      false,
    );
    if (valueHasNestedTag(value)) return null;
    rawParams.push({ name: paramName, value });
    pos = valueEnd + CLOSE_PARAMETER.length;
  }

  pos = skipWhitespace(text, pos);
  if (!text.startsWith(CLOSE_TOOL_CALL, pos)) return null;
  if (pos + CLOSE_TOOL_CALL.length !== text.length) return null;

  if (isHybrid) {
    if (rawParams.length !== HYBRID_PARAMETERS.length) return null;
    const byName = new Map(rawParams.map((param) => [param.name, param.value]));
    if (HYBRID_PARAMETERS.some((name) => !byName.has(name))) return null;
    const server = byName.get('server_name');
    const tool = byName.get('tool_name');
    const argumentsRaw = byName.get('arguments');
    if (
      server === undefined ||
      tool === undefined ||
      argumentsRaw === undefined ||
      !isSafeServerOrToolName(server) ||
      !isSafeServerOrToolName(tool)
    )
      return null;
    const matched = findCatalogEntry(catalog, `${server}__${tool}`);
    if (matched === null) return null;
    const args = parseToolObject(argumentsRaw);
    if (args === null) return null;
    const parts = schemaParts(matched);
    if (parts === null) return null;
    for (const name of parts.required) {
      if (!(name in args)) return null;
    }
    for (const [name, value] of Object.entries(args)) {
      const schema = parts.properties[name];
      if (!isPlainObject(schema) || !jsonValueMatches(schema, value))
        return null;
    }
    return { server, tool, args };
  }

  const sep = qualified.indexOf('__');
  const server = qualified.slice(0, sep);
  const tool = qualified.slice(sep + 2);
  const matched = findCatalogEntry(catalog, qualified);
  if (matched === null) return null;

  // Schema validation: parameters must be an object schema with an explicit
  // properties map; anything unknown is rejected rather than guessed.
  const parts = schemaParts(matched);
  if (parts === null) return null;
  for (const name of parts.required) {
    if (!seen.has(name)) return null;
  }

  const args: Record<string, unknown> = {};
  for (const param of rawParams) {
    const schema = parts.properties[param.name];
    if (!isPlainObject(schema)) return null;
    const converted = convertValue(schema, param.value);
    if (!converted.ok) return null;
    args[param.name] = converted.value;
  }

  return { server, tool, args };
}
