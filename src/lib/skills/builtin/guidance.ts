import type { PromptBlock } from '@/lib/mcp/prompt/composition';
import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';
import { parseSkillMd } from '../SkillMdParser';
import type { SkillIndexView } from '../skillIndex';
import { BUILTIN_SKILL_SOURCES } from './sources';
import { workflowIntent } from './workflowIntent';

const requires: Record<string, string[]> = {
  'android-scripting': ['script__run'],
  'android-file-work': ['android_directory__inventory'],
  'android-organizing': [
    'android_directory__inventory',
    'android_photos__group',
  ],
  'chatless-desktop-shell': ['shell__run'],
  'chatless-desktop-git': ['shell__run'],
};

/** Only packaged Markdown can enter a system message. Never use installed bodies or tool output. */
export function builtinGuidance(
  platform: RuntimePlatform,
  index: SkillIndexView,
  tools: readonly { name: string }[],
  text: string,
) {
  const names = new Set(tools.map((t) => t.name));
  const requested = new Set(
    index.requested.filter((e) => e.builtin).map((e) => e.id),
  );
  const matches = new Set(workflowIntent(text));
  const guides = new Map<string, PromptBlock>();
  const blocks: PromptBlock[] = [];
  for (const source of BUILTIN_SKILL_SOURCES) {
    const { id } = source;
    if (source.platforms && !source.platforms.includes(platform)) continue;
    if (!requires[id]?.some((name) => names.has(name))) continue;
    if (
      !requested.has(id) &&
      (!index.entries.some((e) => e.builtin && e.id === id) ||
        index.userOnlyIds.includes(id))
    )
      continue;
    const body = parseSkillMd(source.markdown).content.trim();
    if (!body) continue;
    const full: PromptBlock = {
      id: `builtin:${id}`,
      layer: 'turn',
      order: 75,
      content: `[Already read: ${id}] This is the complete guide. Do not fetch it again. Use only currently available, authorized tools. Never replay a failed action automatically.\n${body}`,
    };
    guides.set(id, full);
    if (requested.has(id) || matches.has(id)) {
      blocks.push(full);
    } else if (id === 'android-scripting' || id === 'android-file-work') {
      const intro = body.split(/^## /m, 1)[0].trim();
      blocks.push({
        id: full.id,
        layer: 'conversation',
        order: 75,
        content: `[Reference only: ${id} essentials]\n${intro}`,
      });
    }
  }
  return { blocks, guides };
}

/** The executor, not model text or an error message, identifies the failed operation. */
export function failureGuide(
  server: string,
  tool: string,
  output: unknown,
): string | undefined {
  if (!output || typeof output !== 'object') return;
  const receipt = output as {
    error?: { code?: unknown };
    errorDetails?: { code?: unknown };
    resultStatus?: string;
  };
  if (receipt.resultStatus === 'unknown') return;
  const code = receipt.error?.code ?? receipt.errorDetails?.code;
  if (
    server === 'script' &&
    tool === 'run' &&
    (code === 'RUNTIME' || code === 'SYNTAX')
  )
    return 'android-scripting';
  if (
    server === 'android_directory' &&
    typeof code === 'string' &&
    [
      'NO_SUCH_FILE',
      'NO_SUCH_PATH',
      'ROOT_NOT_FOUND',
      'ROOT_REQUIRED',
      'SUBFOLDER_NOT_FOUND',
      'INVALID_PATH',
      'INVALID_ROOT',
    ].includes(code)
  )
    return 'android-file-work';
  if (server === 'shell' && tool === 'run' && code === 'TOOL_FAILED')
    return 'chatless-desktop-shell';
}
