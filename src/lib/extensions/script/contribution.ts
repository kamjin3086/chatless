/**
 * The embedded script runtime as a contribution (ADR-0007 / #324).
 *
 * One tool, one group, and the execution grant as the availability predicate:
 * the grant is default off, so the tool is advertised only where it was
 * allowed - a conversation grant or the global settings switch. Enforcement is
 * not here: `ScriptRunAdapter` re-checks the grant before it invokes the
 * engine, because availability decides what the model sees, not what runs.
 *
 * What deliberately did *not* come here: the engine bounds, the workspace
 * sandbox and the job registry (all Rust side, `src-tauri/src/script`), and
 * the per-command confirmation card - #324 replaces it with the grant.
 */
import {
  SCRIPT_RUN_TOOL_DEFINITION,
  SCRIPT_SERVER,
} from '@/lib/mcp/nativeTools/androidScript';
import type {
  BuiltinExtension,
  ExtensionToolPresentation,
  ToolGroupContribution,
} from '../contracts';

export const SCRIPT_EXTENSION_ID = 'script';

/**
 * Services the platform hands in (§4.2): the platform question arrives as a
 * closure from `assembly.ts`, the same way the Android capabilities do, so
 * the contribution never reaches for `isAndroidTauri` itself.
 */
export interface ScriptExtensionDeps {
  /** Whether this build is the one with the embedded runtime commands. */
  isAndroidPlatform(): boolean;
  /** The execution grant for one conversation (#324): conversation grant or global switch. */
  isScriptExecutionEnabled(conversationId: string): boolean | Promise<boolean>;
}

const SCRIPT_RUN_CARD: ExtensionToolPresentation = {
  titleKey: 'toolCall.scriptRun',
  kind: 'generic',
};

export function createScriptExtension(
  deps: ScriptExtensionDeps,
): BuiltinExtension {
  const groups: ToolGroupContribution[] = [
    {
      id: SCRIPT_SERVER,
      name: 'Embedded script',
      description: 'Run sandboxed JavaScript in the conversation workspace',
      server: SCRIPT_SERVER,
      // Default off means "not advertised until granted": the settings page
      // and a conversation grant are the only ways this tool reaches a model.
      availability: (ctx) =>
        deps.isAndroidPlatform() &&
        deps.isScriptExecutionEnabled(ctx.conversationId ?? ''),
      stickyWhenLoaded: false,
      tools: [
        {
          // `unknown` is the honest declaration: the snippet is arbitrary
          // code, so the risk table refuses to call it a read, and plan mode
          // and auto-replay both stay closed for it.
          definition: SCRIPT_RUN_TOOL_DEFINITION,
          risk: 'unknown',
          presentation: SCRIPT_RUN_CARD,
        },
      ],
      loadAdapter: async () => {
        const mod = await import(
          '@/lib/mcp/pipeline/adapters/ScriptRunAdapter'
        );
        return new mod.ScriptRunAdapter();
      },
    },
  ];

  return {
    id: SCRIPT_EXTENSION_ID,
    defaultEnabled: true,
    toolGroups: groups,
  };
}
