/**
 * Conversation export is generated text, not persisted data: the Markdown and text
 * exports label themselves in the current locale - field labels, role names and the
 * untitled/unknown fallbacks - while the exported conversation itself stays exactly
 * as stored. Title, message content (Chinese included), timestamps, the emoji role
 * prefixes, the image syntax, the separators and the JSON payload never change
 * with the locale, and exporting never mutates the persisted records.
 */
import { format } from 'date-fns';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Locale, TranslationKey } from '@/i18n/types';

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));

// The persisted records the mocked repositories hand back.
const db = vi.hoisted(() => ({
  conversation: null as any,
  messages: [] as any[],
}));

vi.mock('@/store/localeStore', async () => {
  const { translate } = await import('@/i18n');
  return {
    useLocaleStore: {
      getState: () => ({
        locale: localeState.locale,
        t: (key: TranslationKey) => translate(localeState.locale, key),
      }),
    },
  };
});

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getConversationRepository: () => ({
        findById: async (id: string) =>
          db.conversation && db.conversation.id === id ? db.conversation : null,
      }),
      getMessageRepository: () => ({
        getMessagesByConversation: async () => db.messages,
      }),
    }),
  },
}));

import { historyService } from '../historyService';

const CONVERSATION_ID = 'conv-export-locale';
const UNTITLED_CONVERSATION_ID = 'conv-export-untitled';

const CONVERSATION_CREATED_AT = 1705314600000;
const UNTITLED_CREATED_AT = 1705318200000;
const USER_MESSAGE_AT = 1705314660000;
const ASSISTANT_MESSAGE_AT = 1705314720000;

// The same date-fns calls the export makes, so the assertions stay timezone-stable.
const conversationStamp = format(
  new Date(CONVERSATION_CREATED_AT),
  'yyyy-MM-dd HH:mm:ss',
);
const untitledStamp = format(
  new Date(UNTITLED_CREATED_AT),
  'yyyy-MM-dd HH:mm:ss',
);
const userStamp = format(new Date(USER_MESSAGE_AT), 'HH:mm:ss');
const assistantStamp = format(new Date(ASSISTANT_MESSAGE_AT), 'HH:mm:ss');

const USER_CONTENT = '你好，请帮我分析这段缓存代码的瓶颈。';
const ASSISTANT_CONTENT = '瓶颈主要在序列化与反序列化两个环节。';
const IMAGE = 'data:image/png;base64,aW1hZ2U=';

function titledRecords() {
  const conversation = {
    id: CONVERSATION_ID,
    title: '性能优化讨论',
    created_at: CONVERSATION_CREATED_AT,
    updated_at: USER_MESSAGE_AT,
    model_id: 'qwen-max',
    model_provider: 'dashscope',
    messages: [],
    is_favorite: false,
  };
  const messages = [
    {
      id: 'msg-user-1',
      conversation_id: CONVERSATION_ID,
      role: 'user',
      content: USER_CONTENT,
      created_at: USER_MESSAGE_AT,
      updated_at: USER_MESSAGE_AT,
      status: 'sent',
      images: [IMAGE],
    },
    {
      id: 'msg-assistant-1',
      conversation_id: CONVERSATION_ID,
      role: 'assistant',
      content: ASSISTANT_CONTENT,
      created_at: ASSISTANT_MESSAGE_AT,
      updated_at: ASSISTANT_MESSAGE_AT,
      status: 'sent',
    },
  ];
  return { conversation, messages };
}

function untitledRecords() {
  const conversation = {
    id: UNTITLED_CONVERSATION_ID,
    title: '',
    created_at: UNTITLED_CREATED_AT,
    updated_at: UNTITLED_CREATED_AT,
    model_id: '',
    messages: [],
    is_favorite: false,
  };
  return { conversation, messages: [] };
}

function expectedChineseMarkdown(): string {
  return [
    `# 性能优化讨论`,
    ``,
    `**创建时间**: ${conversationStamp}`,
    ``,
    `**模型**: qwen-max`,
    ``,
    `---`,
    ``,
    `## 👤 用户 (${userStamp})`,
    ``,
    USER_CONTENT,
    ``,
    `![image](${IMAGE})`,
    ``,
    `---`,
    ``,
    `## 🤖 助手 (${assistantStamp})`,
    ``,
    ASSISTANT_CONTENT,
    ``,
    ``,
  ].join('\n');
}

function expectedEnglishMarkdown(): string {
  return [
    `# 性能优化讨论`,
    ``,
    `**Created**: ${conversationStamp}`,
    ``,
    `**Model**: qwen-max`,
    ``,
    `---`,
    ``,
    `## 👤 User (${userStamp})`,
    ``,
    USER_CONTENT,
    ``,
    `![image](${IMAGE})`,
    ``,
    `---`,
    ``,
    `## 🤖 Assistant (${assistantStamp})`,
    ``,
    ASSISTANT_CONTENT,
    ``,
    ``,
  ].join('\n');
}

function expectedChineseText(): string {
  return (
    `性能优化讨论\n` +
    `创建时间: ${conversationStamp}\n` +
    `模型: qwen-max\n` +
    `${'='.repeat(50)}\n\n` +
    `[${userStamp}] 用户:\n${USER_CONTENT}\n\n` +
    `${'-'.repeat(30)}\n\n` +
    `[${assistantStamp}] 助手:\n${ASSISTANT_CONTENT}\n\n`
  );
}

function expectedEnglishText(): string {
  return (
    `性能优化讨论\n` +
    `Created: ${conversationStamp}\n` +
    `Model: qwen-max\n` +
    `${'='.repeat(50)}\n\n` +
    `[${userStamp}] User:\n${USER_CONTENT}\n\n` +
    `${'-'.repeat(30)}\n\n` +
    `[${assistantStamp}] Assistant:\n${ASSISTANT_CONTENT}\n\n`
  );
}

describe('history export locale', () => {
  beforeEach(() => {
    localeState.locale = 'zh';
    const { conversation, messages } = titledRecords();
    db.conversation = conversation;
    db.messages = messages;
  });

  it('preserves the exact Chinese markdown export under the default locale', async () => {
    const markdown = await historyService.exportConversation(
      CONVERSATION_ID,
      'markdown',
    );
    expect(markdown).toBe(expectedChineseMarkdown());
  });

  it('preserves the exact Chinese text export under the default locale', async () => {
    const text = await historyService.exportConversation(
      CONVERSATION_ID,
      'txt',
    );
    expect(text).toBe(expectedChineseText());
  });

  it('translates markdown labels and role names to English without touching the payload', async () => {
    localeState.locale = 'en';
    const markdown = await historyService.exportConversation(
      CONVERSATION_ID,
      'markdown',
    );
    expect(markdown).toBe(expectedEnglishMarkdown());
    expect(markdown).not.toContain('创建时间');
    expect(markdown).not.toContain('模型');
    expect(markdown).not.toContain('用户');
    expect(markdown).not.toContain('助手');
  });

  it('translates text export labels and role names to English', async () => {
    localeState.locale = 'en';
    const text = await historyService.exportConversation(
      CONVERSATION_ID,
      'txt',
    );
    expect(text).toBe(expectedEnglishText());
    expect(text).not.toContain('创建时间');
    expect(text).not.toContain('模型');
    expect(text).not.toContain('用户');
    expect(text).not.toContain('助手');
  });

  it('falls back to translated untitled and unknown labels in both formats', async () => {
    const { conversation, messages } = untitledRecords();
    db.conversation = conversation;
    db.messages = messages;

    localeState.locale = 'zh';
    expect(
      await historyService.exportConversation(
        UNTITLED_CONVERSATION_ID,
        'markdown',
      ),
    ).toBe(
      `# 未命名对话\n\n**创建时间**: ${untitledStamp}\n\n**模型**: 未知\n\n---\n\n`,
    );
    expect(
      await historyService.exportConversation(UNTITLED_CONVERSATION_ID, 'txt'),
    ).toBe(
      `未命名对话\n创建时间: ${untitledStamp}\n模型: 未知\n${'='.repeat(50)}\n\n`,
    );

    localeState.locale = 'en';
    expect(
      await historyService.exportConversation(
        UNTITLED_CONVERSATION_ID,
        'markdown',
      ),
    ).toBe(
      `# Untitled conversation\n\n**Created**: ${untitledStamp}\n\n**Model**: Unknown\n\n---\n\n`,
    );
    expect(
      await historyService.exportConversation(UNTITLED_CONVERSATION_ID, 'txt'),
    ).toBe(
      `Untitled conversation\nCreated: ${untitledStamp}\nModel: Unknown\n${'='.repeat(50)}\n\n`,
    );
  });

  it('renders the same persisted conversation in the other language after a switch', async () => {
    localeState.locale = 'zh';
    const zhMarkdown = await historyService.exportConversation(
      CONVERSATION_ID,
      'markdown',
    );
    localeState.locale = 'en';
    const enMarkdown = await historyService.exportConversation(
      CONVERSATION_ID,
      'markdown',
    );

    expect(zhMarkdown).toContain(`**创建时间**: ${conversationStamp}`);
    expect(enMarkdown).toContain(`**Created**: ${conversationStamp}`);
    expect(enMarkdown).not.toContain('创建时间');
    expect(zhMarkdown).not.toContain('Created');
    for (const markdown of [zhMarkdown, enMarkdown]) {
      expect(markdown).toContain(`# 性能优化讨论`);
      expect(markdown).toContain(USER_CONTENT);
      expect(markdown).toContain(ASSISTANT_CONTENT);
      expect(markdown).toContain(`![image](${IMAGE})`);
      expect(markdown).toMatch(new RegExp(`\\d{2}:\\d{2}:\\d{2}\\)`));
    }
  });

  it('exports locale-independent JSON identical to the persisted records', async () => {
    localeState.locale = 'zh';
    const zhJson = await historyService.exportConversation(
      CONVERSATION_ID,
      'json',
    );
    localeState.locale = 'en';
    const enJson = await historyService.exportConversation(
      CONVERSATION_ID,
      'json',
    );

    expect(zhJson).toBe(enJson);
    expect(JSON.parse(zhJson!)).toEqual({
      conversation: db.conversation,
      messages: db.messages,
    });
    expect(zhJson).toContain(USER_CONTENT);
    expect(zhJson).not.toContain('创建时间');
  });

  it('leaves the persisted conversation and messages untouched by every export', async () => {
    const before = JSON.stringify({
      conversation: db.conversation,
      messages: db.messages,
    });

    localeState.locale = 'zh';
    await historyService.exportConversation(CONVERSATION_ID, 'markdown');
    await historyService.exportConversation(CONVERSATION_ID, 'txt');
    localeState.locale = 'en';
    await historyService.exportConversation(CONVERSATION_ID, 'markdown');
    await historyService.exportConversation(CONVERSATION_ID, 'txt');
    await historyService.exportConversation(CONVERSATION_ID, 'json');

    expect(
      JSON.stringify({ conversation: db.conversation, messages: db.messages }),
    ).toBe(before);
  });
});
