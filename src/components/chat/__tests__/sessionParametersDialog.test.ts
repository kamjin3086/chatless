/**
 * The session panel's conversation surface (#140): the lead fields come first, the
 * rest hides behind an accessible Advanced disclosure, and every managed field says
 * where its value comes from. This renders the real dialog over a storage double -
 * the preview must be the merged options the send path would use, the conversation's
 * own choices must survive into it, and the panel's copy must exist in both locales.
 */
import React, { createElement, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { ModelParameterPatch } from '@/types/model-params';
import { rowsFromAdvancedOptions } from '@/lib/chat/advancedParameterMerge';
import type { CustomParameterRow } from '@/lib/chat/advancedParameterMerge';
import {
  SessionParametersDialog,
  buildSessionPreviewOptions,
  patchForStorage,
} from '../SessionParametersDialog';
import { AndroidChatNavigationContext } from '../androidChatNavigation';

const localeState = vi.hoisted(() => ({ locale: 'en' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: typeof localeState) => unknown) =>
    select(localeState),
}));

const promptState = vi.hoisted(() => ({
  prompts: [] as unknown[],
  createPrompt: vi.fn(),
  updatePrompt: vi.fn(),
}));
vi.mock('@/store/promptStore', () => ({
  usePromptStore: Object.assign(
    (select: (state: typeof promptState) => unknown) => select(promptState),
    { getState: () => promptState },
  ),
}));

const chatState = vi.hoisted(() => ({
  conversations: [] as unknown[],
  updateConversation: vi.fn(),
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: Object.assign(
    (select: (state: typeof chatState) => unknown) => select(chatState),
    { getState: () => chatState },
  ),
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// The dialog, its tabs and its tooltips are portal- or state-bound Radix pieces a
// static render never opens; plain elements keep the copy under test inline.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogContent: ({
    children,
    ...props
  }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('div', props, children),
  DialogHeader: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogTitle: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogFooter: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
}));
vi.mock('@/components/ui/tabs', () => ({
  Tabs: ({ children }: PropsWithChildren) => createElement('div', {}, children),
  TabsList: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  TabsTrigger: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  TabsContent: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
}));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: PropsWithChildren) =>
    createElement(React.Fragment, {}, children),
  Tooltip: ({ children }: PropsWithChildren) =>
    createElement(React.Fragment, {}, children),
  TooltipTrigger: ({ children }: PropsWithChildren) =>
    createElement('span', {}, children),
  TooltipContent: () => null,
}));

// The service reads through this module; a static render never runs the load effect,
// but the import chain must stay inert outside the app.
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelParameters: () => Promise.resolve(null),
      setModelParameters: vi.fn(() => true),
      removeModelParameters: vi.fn(() => true),
      getSessionParameters: () => Promise.resolve(null),
      setSessionParameters: vi.fn(() => true),
      removeSessionParameters: vi.fn(() => true),
    },
  },
}));

beforeAll(() => vi.stubGlobal('React', React));

function render(
  currentParameters?: ModelParameterPatch,
  providerName = 'openai',
) {
  return renderToStaticMarkup(
    createElement(SessionParametersDialog, {
      open: true,
      onOpenChange: vi.fn(),
      providerName,
      modelId: 'gpt-4o',
      modelLabel: 'GPT-4o',
      conversationId: 'conv-1',
      onParametersChange: vi.fn(),
      currentParameters,
    }),
  );
}

describe('the session parameters panel', () => {
  it('renders the mobile full-height layout and wrapped session rows inside Android navigation', () => {
    const html = renderToStaticMarkup(
      createElement(
        AndroidChatNavigationContext.Provider,
        {
          value: {
            showConversations: vi.fn(),
            openModelSettings: vi.fn(),
            openSettings: vi.fn(),
          },
        },
        createElement(SessionParametersDialog, {
          open: true,
          onOpenChange: vi.fn(),
          providerName: 'openai',
          modelId: 'gpt-4o',
          modelLabel: 'GPT-4o',
          conversationId: 'conv-1',
          onParametersChange: vi.fn(),
        }),
      ),
    );
    expect(html).toContain('data-mobile-dialog="session"');
    expect(html).toContain('data-session-param-row');
    expect(html).toContain('h-[calc(100dvh-1rem)]');
  });

  it('leads with the four managed fields and folds the rest into Advanced', () => {
    localeState.locale = 'en';
    const html = render({ enableTemperature: true, temperature: 0.7 });
    const order = [
      'Thinking level',
      'Temperature',
      'Max Tokens',
      'Stream responses',
      'Advanced',
    ];
    let cursor = -1;
    for (const label of order) {
      const at = html.indexOf(label);
      expect(at, `missing "${label}"`).toBeGreaterThan(cursor);
      cursor = at;
    }
    // The folded fields and the preview live inside the disclosure.
    for (const label of ['Top P', 'Custom parameters', 'Parameter preview']) {
      expect(html.indexOf(label)).toBeGreaterThan(html.indexOf('Advanced'));
    }
  });

  it('keeps the advanced section an accessible disclosure', () => {
    const html = render();
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
  });

  it('localizes the conversation copy in English', () => {
    localeState.locale = 'en';
    const html = render({ enableTemperature: true, temperature: 0.7 });
    expect(html).toContain('>Follow model</option>');
    expect(html).toContain('>Custom</option>');
    expect(html).toContain('>Do not send</option>');
    expect(html).toContain('Advanced');
    // The footer swaps with the active tab, and a static render sits on the prompt
    // tab; the params action's copy is checked in the catalog the footer renders
    // from, in both locales below.
    expect(
      translate('en', 'settings.sessionParameters.resetToInheritance'),
    ).toBe('Return to inheritance');
    expect(html).toContain('>Automatic</span>');
    expect(html).toContain('>Session</span>');
  });

  it('localizes the conversation copy in Chinese', () => {
    localeState.locale = 'zh';
    const html = render({ enableTemperature: true, temperature: 0.7 });
    expect(html).toContain('>跟随模型</option>');
    expect(html).toContain('>自定义</option>');
    expect(html).toContain('>不下发</option>');
    expect(html).toContain('高级选项');
    expect(
      translate('zh', 'settings.sessionParameters.resetToInheritance'),
    ).toBe('恢复继承');
    expect(html).toContain('>自动</span>');
    expect(html).toContain('>会话参数</span>');
    localeState.locale = 'en';
  });

  it('hides the fields the provider does not support', () => {
    localeState.locale = 'en';
    const openai = render(undefined, 'openai');
    expect(openai).not.toContain('Top K');
    expect(openai).not.toContain('Min P');
    expect(openai).not.toContain('Output format');
    expect(openai).toContain('Stop sequences');
    const ollama = render(undefined, 'ollama');
    expect(ollama).toContain('Top K');
    expect(ollama).toContain('Min P');
    expect(ollama).toContain('Output format');
  });

  it('previews the merged options of the current sparse patch', () => {
    localeState.locale = 'en';
    const html = render({ enableTemperature: true, temperature: 0.7 });
    // The model baseline has not loaded in a static render, so the preview is the
    // conversation's own choices assembled exactly like the send path.
    expect(html).toContain('value="0.7"');
    expect(html).toContain('&quot;temperature&quot;: 0.7');

    const refused = render({ enableTemperature: false });
    expect(refused).not.toContain('&quot;temperature&quot;');

    const custom = render({
      enableTemperature: true,
      temperature: 0.7,
      advancedOptions: { session_knob: 'on' },
    });
    expect(custom).toContain('&quot;session_knob&quot;');
  });

  it('keeps the thinking choice readable in both scopes', () => {
    localeState.locale = 'en';
    const html = render({
      enableThinkingLevel: true,
      thinkingLevel: 'high',
    });
    expect(html).toContain('Inherit the model setting');
    expect(html).toContain('Off: send no thinking level');
  });
});

describe('the session save/preview merge keeps opaque values', () => {
  it('round-trips a stored advancedOptions bag through the rows unchanged', () => {
    // The rows are the session's only editor for advanced options, so an opaque
    // value must survive load -> rows -> storage without being stringified.
    const advanced = {
      nested: { a: 1 },
      list: [1, 2],
      nothing: null,
      empty: '',
      zeroString: '03',
      off: false,
    };
    const rows = rowsFromAdvancedOptions(advanced);
    const stored = patchForStorage(
      { enableTemperature: true, temperature: 0.7 },
      rows,
    );
    expect(stored.advancedOptions).toEqual(advanced);
  });

  it('drops the advancedOptions key when no rows remain', () => {
    const stored = patchForStorage({ enableTemperature: true }, []);
    expect('advancedOptions' in stored).toBe(false);
  });
});

describe('the session preview applies the output budget like the send path', () => {
  it('clamps the conversation limit to the model window it inherits', () => {
    const model = {
      enableMaxTokens: true,
      maxTokens: 8192,
      contextWindow: 4096,
    } as ModelParameterPatch;
    const preview = buildSessionPreviewOptions(model, {}, []);
    expect(preview.maxTokens).toBe(4096);
    expect(preview.contextWindowTokens).toBe(4096);
  });

  it('keeps the provider-reported window when the conversation says nothing', () => {
    const model = {
      enableMaxTokens: true,
      maxTokens: 4096,
      observedContextWindow: 2048,
    } as ModelParameterPatch;
    const preview = buildSessionPreviewOptions(model, {}, []);
    expect(preview.maxTokens).toBe(2048);
    expect(preview.contextWindowTokens).toBe(2048);
  });

  it('lets an explicit refusal forbid an advanced-JSON maxTokens', () => {
    const rows: CustomParameterRow[] = [
      { key: 'maxTokens', value: '500', asString: false },
    ];
    const preview = buildSessionPreviewOptions(
      {},
      { enableMaxTokens: false },
      rows,
    );
    expect('maxTokens' in preview).toBe(false);
  });

  it('lets a conversation override clamp against the model window', () => {
    const model = { contextWindow: 1024 } as ModelParameterPatch;
    const preview = buildSessionPreviewOptions(
      model,
      { enableMaxTokens: true, maxTokens: 8192 },
      [],
    );
    expect(preview.maxTokens).toBe(1024);
  });
});

describe('the streaming field never claims a state that is not sent', () => {
  it('shows a suppressed streaming field as not sent, never as On', () => {
    localeState.locale = 'en';
    const suppressed = render({ enableStreaming: false });
    expect(suppressed).toContain('>Do not send</button>');
    expect(suppressed).not.toContain('>On</button>');

    // A conversation that carries its own value still reads it honestly.
    const on = render({ enableStreaming: true, streaming: true });
    expect(on).toContain('>On</button>');
    const off = render({ enableStreaming: true, streaming: false });
    expect(off).toContain('>Off</button>');
  });
});

describe('the parameter surface stays inert until a load answers', () => {
  it('mounts the params controls inside a disabled fieldset', () => {
    localeState.locale = 'en';
    // A static render never runs the load effect, so the dialog sits in its
    // not-yet-loaded state: the parameter surface must be inert - edits and the
    // reset both - until the model and session bags for this identity arrive.
    const html = render();
    const fieldsetAt = html.indexOf('<fieldset');
    expect(fieldsetAt).toBeGreaterThan(-1);
    const fieldsetTag = html.slice(fieldsetAt, html.indexOf('>', fieldsetAt));
    expect(fieldsetTag).toContain('disabled');

    // The prompt tab lives outside the gate: its editor stays usable while the
    // parameter surface waits for the load.
    expect(html).toContain('<textarea');
  });
});
