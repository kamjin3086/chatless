import { parseToolObject as parseObject } from './strictToolObject';
import { normalizeTextCall } from '@/lib/chat/tool-call-cleanup';
import {
  BracketCallingHandler,
  DeepSeekDsmlHandler,
} from '@/lib/mcp/toolInstruction/formats/handlers/field';
import { decodeQwenCall } from '@/lib/mcp/toolInstruction/formats/handlers/qwen';

export type ToolCatalog = readonly { name: string; parameters?: unknown }[];
type Args = Record<string, unknown>;
type Call = { server: string; tool: string; args?: Args };

function object(value: unknown): value is Args {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function jsonCall(source: string): Call | null {
  const data = parseObject(source);
  if (!data || ('type' in data && data.type !== 'tool_call')) return null;
  const fields = (names: string[]) =>
    names.filter((key) => key in data).map((key) => data[key]);
  const servers = fields(['server', 'serverName']);
  const tools = fields(['tool', 'toolName', 'name']);
  const args = fields(['args', 'arguments']);
  if (servers.length !== 1 || tools.length !== 1 || args.length > 1)
    return null;
  const [server] = servers;
  const [tool] = tools;
  const [params = {}] = args;
  return typeof server === 'string' &&
    typeof tool === 'string' &&
    object(params)
    ? { server, tool, args: params }
    : null;
}

function legacyFunction(body: string): Call[] {
  const match =
    /^<function=([\w-]+)\.([\w.-]+)>\s*(\{[\s\S]*\})\s*<\/function>$/.exec(
      body,
    );
  const args = match && parseObject(match[3]);
  return match && args ? [{ server: match[1], tool: match[2], args }] : [];
}

function decode(raw: string, catalog: ToolCatalog): Call[] {
  if (raw.startsWith('<function=')) return legacyFunction(raw);
  if (raw.startsWith('<tool_call>')) {
    const body = raw.slice(11, -12).trim();
    if (/^<function=[\w-]+\.[\w.-]+>\s*\{/.test(body))
      return legacyFunction(body);
    const call = body.startsWith('<function=')
      ? decodeQwenCall(raw, catalog)
      : jsonCall(body);
    return call ? [call] : [];
  }
  if (raw.startsWith('{')) {
    const call = jsonCall(raw);
    return call ? [call] : [];
  }
  if (raw.startsWith('<use_mcp_tool>')) {
    const match =
      /^<use_mcp_tool>\s*<server_name>([^<]+)<\/server_name>\s*<tool_name>([^<]+)<\/tool_name>\s*(?:<arguments>([\s\S]*)<\/arguments>\s*)?<\/use_mcp_tool>$/.exec(
        raw,
      );
    if (!match) return [];
    const args = parseObject(match[3] ?? '{}');
    return args
      ? [{ server: match[1].trim(), tool: match[2].trim(), args }]
      : [];
  }
  if (raw.startsWith('<|channel|>')) {
    const match =
      /^<\|channel\|>commentary to=([\w.-]+?)(?:__|\.)([\w.-]+)\s*(?:<\|constrain\|>json)?(?:<\|message\|>)?\s*(\{[\s\S]+)$/.exec(
        raw,
      );
    const args = match && parseObject(match[3]);
    return match && args ? [{ server: match[1], tool: match[2], args }] : [];
  }
  if (raw.startsWith('[[calling'))
    return new BracketCallingHandler().parse(raw);
  if (raw.startsWith('<|tool_call>')) {
    const match =
      /^<\|tool_call>\s*call:\s*([\w.-]+?)__([\w.-]+)\s*(\{[\s\S]*\})\s*<tool_call\|>$/.exec(
        raw,
      );
    const args = match && parseObject(match[3]);
    return match && args ? [{ server: match[1], tool: match[2], args }] : [];
  }
  if (raw.startsWith('<｜DSML｜')) return new DeepSeekDsmlHandler().parse(raw);
  return [];
}

// Bound nesting before recursive key sorting / serialization, and reject
// values JSON.stringify would silently rewrite (for example 1e999 → null).
function safeArguments(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(
    ([key, item]) =>
      !['__proto__', 'constructor', 'prototype'].includes(key) &&
      safeArguments(item, depth + 1),
  );
}

/** A complete frame selects exactly one grammar. Never salvage an inner match. */
export function decodeTextCall(raw: string, catalog: ToolCatalog): Call[] {
  try {
    const calls = decode(raw, catalog).map(normalizeTextCall);
    const valid = (name: string) =>
      /^[\w.-]+$/.test(name) && name !== 'unknown' && name !== 'default';
    if (
      calls.some(
        ({ server, tool, args }) =>
          !valid(server) ||
          !valid(tool) ||
          (args !== undefined &&
            (!object(args) ||
              !safeArguments(args) ||
              (server === 'script' &&
                tool === 'run' &&
                'code' in args &&
                'source' in args))),
      )
    )
      return [];
    return calls;
  } catch {
    return [];
  }
}
