/**
 * The phone's own capabilities as a contribution (#269 step 1).
 *
 * The four facts below used to live in a hand-written table (`lib/android/androidCapabilities
 * .ts`) that sat next to the extension registry and answered the same three questions in
 * different words: which servers a phone advertises, what chat state each one needs, and
 * which calls belong to it. Two registries meant two places to update when a capability
 * arrived, and the one invariant that matters - a tool is never advertised where it cannot
 * run - was held by hand.
 *
 * The contract already fits, so nothing here is new machinery:
 *
 * - the group's `availability` is the old `present()` predicate;
 * - `loadAdapter` hands the pipeline the same adapter it used to register statically;
 * - the declared risk is what the one risk table already answers (ADR 0003), and the
 *   registry cross-checks that at build time, so a claim that drifts fails the build;
 * - enablement is the platform, which is what makes "no Android here" mean "no tool that is
 *   certain to fail" instead of a tool whose call ends in a confusing native error.
 *
 * What deliberately did *not* come here: the SAF grant itself, the write permission, folder
 * scope, the risk table's membership, and the platform rules in the system prompt. Those are
 * boundaries and facts, and a contribution describes capability rather than enforcing policy
 * (`docs/internal-extension-plan.md` §7.5). Operational strategy goes to a Skill, which is
 * step 4 of #269.
 */
import {
  ANDROID_COUNTDOWN_SERVER,
  ANDROID_COUNTDOWN_TOOL,
} from '@/lib/mcp/nativeTools/androidCountdown';
import {
  ANDROID_DIRECTORY_SERVER,
  ANDROID_DIRECTORY_TOOLS,
} from '@/lib/mcp/nativeTools/androidDirectory';
import {
  ANDROID_DOCUMENT_SERVER,
  ANDROID_DOCUMENT_TOOLS,
} from '@/lib/mcp/nativeTools/androidDocument';
import {
  ANDROID_PHOTOS_SERVER,
  ANDROID_PHOTOS_TOOL,
} from '@/lib/mcp/nativeTools/androidPhotos';
import type { BuiltinExtension, ToolGroupContribution } from '../contracts';

export const ANDROID_EXTENSION_ID = 'android';

/**
 * Services the platform has to hand in (§4.2): a contribution may not reach for `invoke`
 * itself, so the three presence checks - which are native questions - arrive as closures
 * from `assembly.ts`, the same way the knowledge mount count and the web-search toggle do.
 */
export interface AndroidExtensionDeps {
  /** Whether this build is the one with the Kotlin plugins behind these commands. */
  isAndroidPlatform(): boolean;
  /** Any folder the user has authorized for the agent, in this app, at all. */
  hasAuthorizedFolders(): boolean | Promise<boolean>;
  /** A document this conversation attached and still holds. */
  hasAttachedDocument(conversationId?: string): boolean | Promise<boolean>;
  /** A photo batch this conversation picked and still holds. */
  hasSelectedPhotos(conversationId?: string): boolean | Promise<boolean>;
}

/**
 * The read half of the folder tools: listing, counting and reading text add nothing.
 * `write_file`, `export`, `rename` and `move` stay what the table calls them (`unknown`),
 * which is also what keeps them out of plan mode. This list is a statement of intent that
 * `registry.ts` verifies against `toolRisk()` at build time; it cannot silently widen it.
 */
const FOLDER_READS = ['inventory', 'summarize', 'read_file'];

function riskFor(
  reads: readonly string[],
  toolName: string,
): 'read' | 'unknown' {
  return reads.includes(toolName) ? 'read' : 'unknown';
}

export function createAndroidExtension(
  deps: AndroidExtensionDeps,
): BuiltinExtension {
  const groups: ToolGroupContribution[] = [
    {
      id: ANDROID_COUNTDOWN_SERVER,
      name: 'Android timer',
      description: 'Hand a countdown to the phone clock',
      server: ANDROID_COUNTDOWN_SERVER,
      // Nothing about this depends on the conversation, so it is offered wherever the
      // platform is. The predicate still has to exist: a group without one is discover-only,
      // and the phone used to carry this tool in every step.
      availability: () => deps.isAndroidPlatform(),
      stickyWhenLoaded: false,
      tools: [
        {
          definition: ANDROID_COUNTDOWN_TOOL,
          risk: riskFor([], ANDROID_COUNTDOWN_TOOL.name),
        },
      ],
      loadAdapter: async () => {
        const mod = await import(
          '@/lib/mcp/pipeline/adapters/AndroidCountdownAdapter'
        );
        return new mod.AndroidCountdownAdapter();
      },
    },
    {
      id: ANDROID_DOCUMENT_SERVER,
      name: 'Android document',
      description: 'Search and quote the document this conversation attached',
      server: ANDROID_DOCUMENT_SERVER,
      availability: (ctx) => deps.hasAttachedDocument(ctx.conversationId),
      stickyWhenLoaded: false,
      tools: ANDROID_DOCUMENT_TOOLS.map((definition) => ({
        definition,
        risk: riskFor(['search', 'excerpt'], definition.name),
      })),
      loadAdapter: async () => {
        const mod = await import(
          '@/lib/mcp/pipeline/adapters/AndroidDocumentAdapter'
        );
        return new mod.AndroidDocumentAdapter();
      },
    },
    {
      id: ANDROID_PHOTOS_SERVER,
      name: 'Android photos',
      description: 'Work with the photo batch this conversation picked',
      server: ANDROID_PHOTOS_SERVER,
      availability: (ctx) => deps.hasSelectedPhotos(ctx.conversationId),
      stickyWhenLoaded: false,
      tools: [
        {
          definition: ANDROID_PHOTOS_TOOL,
          risk: riskFor([ANDROID_PHOTOS_TOOL.name], ANDROID_PHOTOS_TOOL.name),
        },
      ],
      loadAdapter: async () => {
        const mod = await import(
          '@/lib/mcp/pipeline/adapters/AndroidPhotosAdapter'
        );
        return new mod.AndroidPhotosAdapter();
      },
    },
    {
      id: ANDROID_DIRECTORY_SERVER,
      name: 'Android folders',
      description:
        'Read, write and organise inside a folder the user authorized',
      server: ANDROID_DIRECTORY_SERVER,
      // An authorized folder belongs to the app, not to one chat: a folder handed over once
      // stays readable from any conversation unless the user switched it off (#228). The
      // predicate is therefore app-level, and `false` here means "nothing to read yet", which
      // is also the only honest reason the folder tools are missing.
      availability: () => deps.hasAuthorizedFolders(),
      stickyWhenLoaded: false,
      tools: ANDROID_DIRECTORY_TOOLS.map((definition) => ({
        definition,
        risk: riskFor(FOLDER_READS, definition.name),
      })),
      loadAdapter: async () => {
        const mod = await import(
          '@/lib/mcp/pipeline/adapters/AndroidDirectoryAdapter'
        );
        return new mod.AndroidDirectoryAdapter();
      },
    },
  ];

  return {
    id: ANDROID_EXTENSION_ID,
    // The static default is true because there is no user switch to model: what this build
    // can run is answered live by `assembly.isExtensionEnabled`, which is where the platform
    // question belongs. Registered on every platform means the four server names are claimed
    // everywhere - a desktop should not send a call for a phone tool to an external server,
    // and a synchronized configuration must not take a name the phone needs.
    defaultEnabled: true,
    toolGroups: groups,
  };
}
