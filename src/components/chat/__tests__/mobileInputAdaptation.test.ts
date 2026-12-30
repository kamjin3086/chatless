import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');

it('hides MCP controls on Android while keeping file mentions available', () => {
  const chatInput = read('../ChatInput.tsx');
  expect(chatInput).toMatch(/\{!android && \(\s*<McpQuickToggle/);
  expect(chatInput).toContain('showMcp={!android}');
  expect(chatInput).toContain('!android && !composing');
  const mention = read('../input/McpMentionPanel.tsx');
  expect(mention).toContain('if (!showMcp)');
  expect(mention).toContain('{showMcp && (');
});

it('places context usage on the composer right side and hides its bubble controls on Android', () => {
  const input = read('../ChatInput.tsx');
  const notice = read('../AgentRunNotice.tsx');
  expect(input).toMatch(/data-composer-send[\s\S]*?<ContextCompressionButton/);
  expect(input.indexOf('<WebSearchToggle')).toBeLessThan(
    input.indexOf('data-composer-send'),
  );
  expect(input).not.toContain('android && currentConvId');
  expect(notice).not.toContain('requestCompact(');
});

it('opens search provider settings inside the Android settings surface', () => {
  const toggle = read('../input/WebSearchToggle.tsx');
  expect(toggle).toContain("androidNavigation.openSettings('webSearch')");
  expect(toggle).toContain('min-h-11 w-full text-sm');
});

it('gives both parameter dialogs a full-height mobile layout with wrapped parameter rows', () => {
  const session = read('../SessionParametersDialog.tsx');
  const model = read('../ModelParametersDialog.tsx');
  const css = read('../../../styles/globals.css');
  expect(session).toContain(
    "data-mobile-dialog={android ? 'session' : undefined}",
  );
  expect(model).toContain("data-mobile-dialog={android ? 'model' : undefined}");
  expect(session).toContain('flex min-h-0 flex-1 flex-col');
  expect(model).toContain('data-param-row');
  expect(css).toContain('[data-mobile-dialog="session"]');
  expect(css).toContain('[data-mobile-dialog="model"] [data-param-row]');
});
