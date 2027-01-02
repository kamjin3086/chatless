import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProtocolStatus } from '../AdvancedSettingsDialog';
import { decideProtocol } from '@/lib/mcp/agentLoop/resolveAgentToolCapability';
vi.mock('@/i18n/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
describe('protocol status reflects the selected model rather than a family badge', () => {
  it.each(['model', 'provider', 'global', 'auto', 'legacy'] as const)(
    'explains %s',
    (scope) => {
      const decision = decideProtocol('openai-compatible', 'Qwen4-35B-A3B', {
        scope,
        strategy:
          scope === 'legacy'
            ? 'disabled'
            : scope === 'auto'
              ? 'auto'
              : 'prompt',
      });
      const html = renderToStaticMarkup(
        createElement(ProtocolStatus, { decision }),
      );
      expect(html).toContain(`strategy.${decision.track}`);
      expect(html).toContain(`scope.${scope}`);
      expect(html).toContain('unverified');
      expect(html).toContain('openai-compatible');
    },
  );
});
