import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { translate } from '@/i18n';
import type { Locale, TranslationKey } from '@/i18n/types';
import { ScriptExecutionSettings } from '../ScriptExecutionSettings';

/**
 * The #324 acceptance gap: the conversation grant used to be reachable only
 * as a revoke - the card hid the grant control, so no user could ever allow
 * scripts for the current conversation from the app. These tests pin the
 * three states the card must show (no open conversation, conversation
 * ungranted, conversation granted), the global switch's independence from
 * the conversation row, and the phone-compatible compact mount.
 *
 * Server rendering rather than a browser, per the settings-test convention:
 * what is worth pinning here is which control a state shows and which copy
 * a locale owes - the grant/revoke logic itself is pinned in
 * `src/lib/mcp/__tests__/scriptGrant.test.ts`.
 *
 * The stores are plain objects, not the real zustand stores: server rendering
 * reads a store's initial-state snapshot, not what a test wrote into it, so
 * the state the card reads is set here and rendered from.
 */
const settings = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  currentConversationId: null as string | null,
  globalEnabled: false,
  globalNetworkEnabled: false,
  conversationTools: {} as Record<string, string[]>,
}));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (
    selector?: (state: {
      locale: Locale;
      t: (key: TranslationKey) => string;
    }) => unknown,
  ) => {
    const state = {
      locale: settings.locale,
      t: (key: TranslationKey) => translate(settings.locale, key),
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('@/store/chatStore', () => ({
  useChatStore: (
    selector: (state: { currentConversationId: string | null }) => unknown,
  ) => selector({ currentConversationId: settings.currentConversationId }),
}));

vi.mock('@/store/scriptGrantStore', () => {
  const useScriptGrantStore = (
    selector?: (state: { globalEnabled: boolean }) => unknown,
  ) => {
    const state = {
      globalEnabled: settings.globalEnabled,
      globalNetworkEnabled: settings.globalNetworkEnabled,
    };
    return selector ? selector(state) : state;
  };
  useScriptGrantStore.getState = () => ({
    globalEnabled: settings.globalEnabled,
    globalNetworkEnabled: settings.globalNetworkEnabled,
    _load: vi.fn().mockResolvedValue(undefined),
  });
  return { useScriptGrantStore };
});

vi.mock('@/store/conversationAccessStore', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/store/conversationAccessStore')>();
  const useConversationAccessStore = (
    selector?: (state: {
      conversations: Record<string, { tools: string[] }>;
    }) => unknown,
  ) => {
    const state = {
      conversations: Object.fromEntries(
        Object.entries(settings.conversationTools).map(([id, tools]) => [
          id,
          { automatic: false, tools, directories: [], levels: {} },
        ]),
      ),
    };
    return selector ? selector(state) : state;
  };
  useConversationAccessStore.getState = () => ({
    conversations: {},
    revisions: {},
  });
  return { ...actual, useConversationAccessStore };
});

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

afterEach(() => {
  settings.locale = 'zh';
  settings.currentConversationId = null;
  settings.globalEnabled = false;
  settings.globalNetworkEnabled = false;
  settings.conversationTools = {};
});

function render(compact = false): string {
  return renderToStaticMarkup(
    createElement(ScriptExecutionSettings, { compact }),
  );
}

const zh = (key: TranslationKey) => translate('zh', key);

describe('ScriptExecutionSettings', () => {
  it('offers a grant action for an ungranted conversation, never only a revoke', () => {
    settings.currentConversationId = 'conv-1';
    const html = render();

    expect(html).toContain(zh('settings.security.script.conversation'));
    expect(html).toContain(zh('settings.security.script.conversationHint'));
    expect(html).toContain(zh('settings.security.script.grantConversation'));
    // Default off: nothing is allowed until the user acts, so no revoke row.
    expect(html).not.toContain(
      zh('settings.security.script.revokeConversation'),
    );
    expect(html).not.toContain(
      zh('settings.security.script.conversationNotice'),
    );
  });

  it('shows the revoke action once the conversation is granted', () => {
    settings.currentConversationId = 'conv-1';
    settings.conversationTools['conv-1'] = [JSON.stringify(['script', 'run'])];
    const html = render();

    expect(html).toContain(zh('settings.security.script.conversationNotice'));
    expect(html).toContain(zh('settings.security.script.revokeConversation'));
    expect(html).not.toContain(
      zh('settings.security.script.grantConversation'),
    );
  });

  it('says what to do when no conversation is open', () => {
    settings.currentConversationId = null;
    const html = render();

    expect(html).toContain(zh('settings.security.script.noConversation'));
    expect(html).not.toContain(
      zh('settings.security.script.grantConversation'),
    );
    expect(html).not.toContain(
      zh('settings.security.script.revokeConversation'),
    );
    // The global switch stays available without a conversation.
    expect(html).toContain(zh('settings.security.script.global'));
  });

  it('follows the current conversation when it switches', () => {
    settings.conversationTools['conv-a'] = [JSON.stringify(['script', 'run'])];

    settings.currentConversationId = 'conv-a';
    expect(render()).toContain(
      zh('settings.security.script.revokeConversation'),
    );

    settings.currentConversationId = 'conv-b';
    const other = render();
    expect(other).toContain(zh('settings.security.script.grantConversation'));
    expect(other).not.toContain(
      zh('settings.security.script.revokeConversation'),
    );
    // The grant of the first conversation is untouched by the switch.
    expect(settings.conversationTools['conv-a']).toEqual([
      JSON.stringify(['script', 'run']),
    ]);
  });

  it('renders the global switch from the store, independent of the conversation', () => {
    settings.currentConversationId = 'conv-1';
    settings.conversationTools['conv-1'] = [JSON.stringify(['script', 'run'])];

    // Off by default: the "Off" segment is the highlighted one.
    const off = render();
    expect(off).toContain('bg-blue-600 text-white">关闭');
    expect(off).not.toContain('bg-blue-600 text-white">开启');

    settings.globalEnabled = true;
    const on = render();
    expect(on.match(/bg-blue-600 text-white">开启/g)?.length).toBe(1);
    // The network switch is independent and remains off.
    expect(on).toContain('bg-blue-600 text-white">关闭');
    // Global on makes the current conversation effectively allowed; the per-conversation
    // revoke control is not shown while it would not override the global switch.
    expect(on).toContain(zh('settings.security.script.conversationNotice'));
    expect(on).not.toContain(zh('settings.security.script.revokeConversation'));
  });

  it('names every new control in both locales', () => {
    settings.currentConversationId = 'conv-1';
    const zhCopy = render();
    settings.locale = 'en';
    const en = render();

    for (const [english, chinese] of [
      [
        'Allow script execution in this conversation',
        '在当前对话中开启计算与处理',
      ],
      ['Allow in this conversation', '开启当前对话'],
    ] as const) {
      expect(en).toContain(english);
      expect(zhCopy).toContain(chinese);
    }
    expect(en).toContain('independent of the global switch');
    expect(zhCopy).toContain('与全局开关相互独立');

    settings.currentConversationId = null;
    settings.locale = 'zh';
    const zhNone = render();
    settings.locale = 'en';
    const enNone = render();
    expect(enNone).toContain('Open a conversation to manage its script grant.');
    expect(zhNone).toContain('打开一个对话后，就能为它开启计算与处理。');
  });

  it('renders independent network controls and conversation network grant', () => {
    settings.currentConversationId = 'conv-1';
    const html = render();
    expect(html).toContain(zh('settings.security.script.network'));
    expect(html).toContain(
      zh('settings.security.script.grantNetworkConversation'),
    );
    expect(html).not.toContain(
      zh('settings.security.script.revokeNetworkConversation'),
    );
    settings.conversationTools['conv-1'] = [
      JSON.stringify(['script', 'run']),
      JSON.stringify(['script_network', 'run']),
    ];
    const granted = render();
    expect(granted).toContain(
      zh('settings.security.script.networkConversationNotice'),
    );
    expect(granted).toContain(
      zh('settings.security.script.revokeNetworkConversation'),
    );
    expect(granted).not.toContain(
      zh('settings.security.script.grantNetworkConversation'),
    );
    settings.currentConversationId = null;
    expect(render()).toContain(
      zh('settings.security.script.networkNoConversation'),
    );
  });

  it('mounts a phone-compatible compact card with a switch control', () => {
    settings.currentConversationId = 'conv-1';
    const compact = render(true);

    expect(compact).toContain(zh('settings.security.script.title'));
    expect(compact).toContain(zh('settings.security.script.global'));
    expect(compact).toContain(zh('settings.security.script.grantConversation'));
    // The phone page uses switches, not the desktop on/off segment.
    expect(compact).toContain('role="switch"');
    expect(compact).not.toContain('>开启<');
    expect(compact).not.toContain('>关闭<');

    // The desktop card keeps the segmented on/off control.
    settings.locale = 'en';
    const desktop = render(false);
    expect(desktop).not.toContain('role="switch"');
    expect(desktop).toContain('>On<');
    expect(desktop).toContain('>Off<');
  });
});
