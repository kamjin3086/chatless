/**
 * The single static manifest of builtin extensions (§5.3).
 *
 * This is the ONLY place that names concrete extensions; the core runtime must
 * never import this module directly (enforced by boundaries.test.ts). The
 * assembly entry (`assembly.ts`) passes these contributions - with their
 * injected dependencies - into `buildExtensionRegistry`.
 *
 * PR B: knowledge is the first entry, taking over its hand-written group
 * (plan §10 phase 2). PR F: prompt management is the second, taking over the
 * `prompt` group on the `system` server - the read/write/approval-path pilot.
 */
import { createKnowledgeExtension } from './knowledge/contribution';
import type { ExtensionAssemblyDeps as KnowledgeAssemblyDeps } from './knowledge/contribution';
import { createPromptManagementExtension } from './prompts/contribution';
import { createWebSearchExtension } from './websearch/contribution';
import type { WebSearchDeps } from './websearch/contribution';
import { createAndroidExtension } from './android/contribution';
import type { AndroidExtensionDeps } from './android/contribution';
import { createScriptExtension } from './script/contribution';
import type { ScriptExtensionDeps } from './script/contribution';
import type { BuiltinExtension } from './contracts';

export interface ExtensionAssemblyDeps extends KnowledgeAssemblyDeps {
  web: WebSearchDeps;
  android: AndroidExtensionDeps;
  script: ScriptExtensionDeps;
}

export function assembleBuiltinExtensions(
  deps: ExtensionAssemblyDeps,
): BuiltinExtension[] {
  return [
    // Manifest order is catalog order: the retired TOOL_GROUPS placed the
    // prompt entry before knowledge, so the manifest keeps that sequence and
    // search pagination looks like it always did. Web search joined last of
    // those three; its tools sat inside the core group, so there is no prior
    // group position.
    createPromptManagementExtension(),
    createKnowledgeExtension(deps.knowledge),
    createWebSearchExtension(deps.web),
    // The phone's own tools sat at the end of the core list, which was never a
    // position a group could take over; they join at the end here, and on a phone
    // they are injected by their predicates every step rather than searched for,
    // so pagination is the only thing that moved (#269 step 1).
    //
    // Registered everywhere, enabled where the native commands exist: the enablement answer
    // is a live platform question (`assembly.isExtensionEnabled`), so the four server names
    // are claimed on every platform - a desktop must not send a call for a phone tool to an
    // external MCP server, and a synced configuration cannot take a name the phone needs.
    createAndroidExtension(deps.android),
    // The embedded runtime (#324) joins last: it is the only built-in whose
    // availability is a user grant rather than a platform fact, so it sits
    // apart from the four phone capabilities above.
    createScriptExtension(deps.script),
  ];
}
