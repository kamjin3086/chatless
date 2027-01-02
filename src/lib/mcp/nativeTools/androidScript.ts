import type { McpTool } from '@/lib/mcp/McpClient';

export const SCRIPT_SERVER = 'script';
export const SCRIPT_RUN_TOOL = 'run';
/** Text-only endpoints do not receive the native input schema. */
export const SCRIPT_CHANNEL_HINT =
  'For script__run use <server_name>script</server_name><tool_name>run</tool_name> with a JavaScript string in source. For the current device time use {"source":"clock.now()"}; no network is needed.';
/** Mirrors `engine::MAX_SOURCE_BYTES` in `src-tauri/src/script/engine.rs`. */
export const SCRIPT_MAX_SOURCE_BYTES = 256 * 1024;
/** Mirrors `engine::MAX_TIMEOUT_MS`; the engine clamps anything past it. */
export const SCRIPT_MAX_TIMEOUT_MS = 120_000;

export function isScriptTool(server: string, tool: string): boolean {
  return server === SCRIPT_SERVER && tool === SCRIPT_RUN_TOOL;
}

export function isScriptServer(server: string): boolean {
  return (
    String(server ?? '')
      .trim()
      .toLowerCase() === SCRIPT_SERVER
  );
}

/** The camelCase mirror of `engine::ScriptRunReceipt`. */
export interface ScriptRunReceipt {
  ok: boolean;
  result?: unknown;
  resultTruncated?: boolean;
  error?: { code: string; message: string };
  stdout?: string;
  stdoutTruncated?: boolean;
  durationMs?: number;
  timedOut?: boolean;
  cancelled?: boolean;
}

export const SCRIPT_RUN_TOOL_DEFINITION: McpTool = {
  name: SCRIPT_RUN_TOOL,
  description:
    'Run one JavaScript snippet in the embedded QuickJS runtime. Read the `android-scripting` skill with skill__guide first unless already supplied: it documents workspace, clock.now(), granted `files` operations, optional network `fetch`, limits and error handling. No shell; network access requires the separate grant. Return a JSON-serializable value; stdout is captured separately.',
  input_schema: {
    schema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description:
            'The JavaScript source to run. One snippet, no imports: the runtime has no module loader and no host APIs beyond the documented globals.',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 1,
          maximum: SCRIPT_MAX_TIMEOUT_MS,
          description:
            'Optional deadline for this run in milliseconds; defaults to 30000 and is clamped to 120000.',
        },
      },
      required: ['source'],
      additionalProperties: false,
    },
  },
};
