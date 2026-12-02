/**
 * Capability directory. It intentionally has one operation: search the whole
 * enabled directory, then expose the selected capability on the next turn.
 */
import type { ToolAdapter } from '../ToolAdapter';
import type { ToolInvocation } from '../ToolInvocation';
import { getToolsForGroup, TOOLS_DISCOVER_SERVER_NAME, TOOL_GROUPS } from '@/lib/mcp/nativeTools/toolRegistry';
import { getExtensionRegistry } from '@/lib/extensions/assembly';
import type { ExtensionRegistry } from '@/lib/extensions/registry';
import { useToolLoadRequestStore } from '@/store/toolLoadRequestStore';
import { getEnabledConfiguredServers } from '@/lib/mcp/chatIntegration';
import { persistentCache } from '@/lib/mcp/persistentCache';
import { isAndroidRuntime } from '@/lib/utils/runtimePlatform';
import { ANDROID_DIRECTORY_SERVER } from '@/lib/mcp/nativeTools/androidDirectory';
import { isReservedMcpServerName } from '@/lib/mcp/serverNamePolicy';

interface CatalogItem {
  source: 'builtin' | 'mcp';
  group?: string;
  server: string;
  name: string;
  description: string;
}

export class ToolsRegistryAdapter implements ToolAdapter {
  readonly server = TOOLS_DISCOVER_SERVER_NAME;

  // Injectable for tests (disabled-extension catalog case); production uses
  // the assembled singleton.
  constructor(
    private readonly registry: () => ExtensionRegistry = getExtensionRegistry,
  ) {}

  canHandle(invocation: ToolInvocation): boolean {
    return String(invocation.server || '').toLowerCase() === TOOLS_DISCOVER_SERVER_NAME;
  }

  async execute(invocation: ToolInvocation): Promise<unknown> {
    if (String(invocation.tool || '').toLowerCase() !== 'search') {
      return { ok: false, error: 'Unknown tools command. Use tools__search.' };
    }
    return this.handleSearch(invocation.args || {}, invocation.conversationId);
  }

  private async handleSearch(args: Record<string, unknown>, conversationId?: string): Promise<unknown> {
    const query = String(args.query || '').trim().toLowerCase();
    const offset = Math.max(0, Number(args.cursor || 0));
    const limit = Math.max(1, Math.min(50, Number(args.limit || 20)));
    if (!query) return { ok: false, error: 'query is required' };

    const builtin: CatalogItem[] = TOOL_GROUPS.flatMap((group) => getToolsForGroup(group.id).map(({ server, tool }) => ({
      source: 'builtin' as const,
      group: group.id,
      server,
      name: tool.name,
      description: tool.description || '',
    })));
    // Contributed groups join the same catalog view through the ENABLED view
    // (Registry four states, external review P0-1): a disabled extension is
    // not discoverable (A05 "找不到"), while an enabled-but-unavailable group
    // stays discoverable - discovery reveals capability existence, injection
    // remains availability-gated. A hit on their group id requestLoads them
    // exactly like a hand-written group.
    for (const group of this.registry().enabledGroups()) {
      for (const t of group.tools) {
        builtin.push({
          source: 'builtin',
          group: group.id,
          server: group.server,
          name: String(t.definition.name),
          description: String(t.definition.description || ''),
        });
      }
    }

    // A failing remote server only omits its own entries. Local discovery must
    // remain usable when a configured MCP endpoint is unavailable.
    const enabledServers = (await getEnabledConfiguredServers())
      // A contributed name is the application's own even where the capability is switched
      // off, so a stale configuration that still carries it lists nothing here: the same
      // claim the executor honors (A05) and the config-time check rename by (#269).
      .filter(
        (server) =>
          !isReservedMcpServerName(server) &&
          !this.registry().serverClaim(server),
      );
    const external = await Promise.all(enabledServers.map(async (server): Promise<CatalogItem[]> => {
      try {
        const tools = await persistentCache.getToolsWithCache(server);
        return (Array.isArray(tools) ? tools : [])
          .filter((tool) => tool?.name)
          .map((tool) => ({
            source: 'mcp' as const,
            server,
            name: String(tool.name),
            description: String(tool.description || ''),
          }));
      } catch {
        return [];
      }
    }));

    const matches = [...builtin, ...external.flat()]
      .filter((item) => `${item.server} ${item.name} ${item.description}`.toLowerCase().includes(query));
    const page = matches.slice(offset, offset + limit);
    const groupsToLoad = [...new Set(page.flatMap((item) => item.group ? [item.group] : []))];
    const serversToLoad = [...new Set(page.filter((item) => item.source === 'mcp').map((item) => item.server))];
    const state = useToolLoadRequestStore.getState();
    for (const group of groupsToLoad) state.requestLoad(group, conversationId);
    for (const server of serversToLoad) state.loadMcpServer(server, conversationId);

    return {
      ok: true,
      query,
      results: page,
      nextCursor: offset + page.length < matches.length ? offset + page.length : null,
      total: matches.length,
      hint: page.length
        ? 'The matching capability becomes available in the next model step.'
        : androidHint(await folderCapability(conversationId)),
    };
  }
}

/**
 * Is there a folder to read? The hint says "attach one" or "they are already here", and the
 * one answer to that question is the folder group's own predicate (#269), not a second read
 * of the authorization list.
 */
async function folderCapability(conversationId?: string): Promise<boolean> {
  return (
    await getExtensionRegistry().availableGroup(ANDROID_DIRECTORY_SERVER, {
      conversationId: conversationId || undefined,
    })
  ) !== undefined;
}

/**
 * An empty search on a phone used to answer "No tools matched", which reads as "search
 * differently" and costs two more rounds. On Android the honest answer is that whole families do
 * not exist here, and that files arrive only when the user hands them over.
 */
export function androidHint(folderAuthorized: boolean): string {
  if (!isAndroidRuntime()) return 'No tools matched.';
  // The strategy half of this used to be three sentences about which tool answers which
  // question; the phone's own skill says that now (#269 step 4). What a dead-end search
  // still needs is the platform fact and where files come from at all.
  return (
    'No tools matched. This is an Android phone: there is no filesystem or shell tool here, so '
    + 'searching for one keeps returning nothing. Files come from a folder the user attaches '
    + '(android_directory__*), photos they pick (android_photos__group), and the document this '
    + 'chat holds (android_document__search). ' +
    (folderAuthorized
      ? 'A folder is already authorized: start with android_directory__inventory.'
      : 'Ask the user to attach the folder from the attachment menu.')
  );
}
