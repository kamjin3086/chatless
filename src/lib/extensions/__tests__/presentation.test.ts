/**
 * A contribution names its tool card with data instead of a branch in the card layer
 * (#269 step 2), and the two ways data goes wrong are what this patrols: a key no locale
 * carries, and an argument the tool does not take. Both would otherwise show up as internal
 * vocabulary on a card a person is reading on a phone. Same shape as the registration patrol
 * in `consistency.test.ts`: walk the real assembled registry, cross-check the seams.
 */
import { describe, expect, it } from 'vitest';
import { assembleBuiltinExtensions } from '../builtin';
import { buildExtensionRegistry } from '../registry';
import type {
  ExtensionToolContribution,
  ToolGroupContribution,
} from '../contracts';
import zhCN from '@/i18n/locales/zh-CN';
import enUS from '@/i18n/locales/en-US';

const registry = buildExtensionRegistry(
  assembleBuiltinExtensions({
    knowledge: { hasConversationKnowledge: async () => true },
    web: { isWebSearchEnabled: () => true },
    android: {
      // The phone build declares the cards, so it is the one whose manifest is checked.
      isAndroidPlatform: () => true,
      hasAuthorizedFolders: async () => true,
      hasAttachedDocument: async () => true,
      hasSelectedPhotos: async () => true,
    },
  }),
);

const declared: Array<[ToolGroupContribution, ExtensionToolContribution]> =
  registry
    .groups()
    .flatMap((group) =>
      group.tools
        .filter((tool) => tool.presentation)
        .map(
          (tool) =>
            [group, tool] as [ToolGroupContribution, ExtensionToolContribution],
        ),
    );

describe('contributed display metadata', () => {
  it('has something to check - a contribution declares a card', () => {
    expect(declared.length).toBeGreaterThan(0);
  });

  it('names a title key both locales carry', () => {
    const offenders: string[] = [];
    for (const [group, tool] of declared) {
      const p = tool.presentation!;
      const keys = [
        p.titleKey,
        ...(p.titleKeysByArg ? Object.values(p.titleKeysByArg.keys) : []),
      ].filter((key): key is string => Boolean(key));
      for (const key of keys) {
        if (!(key in zhCN))
          offenders.push(`${group.id}/${tool.definition.name} → ${key} (zh)`);
        if (!(key in enUS))
          offenders.push(`${group.id}/${tool.definition.name} → ${key} (en)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('names only values the card layer knows how to render', () => {
    const KINDS = ['generic', 'query', 'path', 'url', 'shell'];
    const FORMATS = ['path', 'query', 'mime', 'duration'];
    for (const [group, tool] of declared) {
      const p = tool.presentation!;
      const at = `${group.id}/${tool.definition.name}`;
      if (p.kind) expect(KINDS, `${at} kind ${p.kind}`).toContain(p.kind);
      if (p.detailFormat)
        expect(FORMATS, `${at} detailFormat ${p.detailFormat}`).toContain(
          p.detailFormat,
        );
    }
  });

  it('points at arguments the tool actually takes', () => {
    for (const [group, tool] of declared) {
      const p = tool.presentation!;
      const at = `${group.id}/${tool.definition.name}`;
      const schema = (
        tool.definition as unknown as {
          input_schema?: { schema?: { properties?: Record<string, unknown> } };
        }
      ).input_schema?.schema;
      const args = Object.keys(schema?.properties ?? {});
      const named = p.detailArgs ?? (p.detailArg ? [p.detailArg] : []);
      for (const arg of named) {
        expect(
          args,
          `${at} shows "${arg}", which its schema does not declare`,
        ).toContain(arg);
      }
      if (p.titleKeysByArg) {
        expect(
          args,
          `${at} switches its title on "${p.titleKeysByArg.arg}"`,
        ).toContain(p.titleKeysByArg.arg);
      }
    }
  });

  it('gives every tool the phone contributes a card of its own', () => {
    // The wire names are the internal seam, and the phone has no desktop twin to fall back on.
    for (const id of [
      'android_directory',
      'android_photos',
      'android_document',
      'android_countdown',
    ]) {
      const group = registry.group(id);
      expect(group, `${id} is not registered`).toBeDefined();
      const missing = group!.tools
        .filter((tool) => !tool.presentation)
        .map((tool) => tool.definition.name);
      expect(missing, `${id} tools without a card`).toEqual([]);
    }
  });
});
