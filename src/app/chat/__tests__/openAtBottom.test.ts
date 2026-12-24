import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The chat page once anchored the opened conversation on the last user message
// at a viewport bias; the product position is now "open at the bottom". The
// rejected anchor must not creep back into the mount path.
const pageSource = readFileSync(
  fileURLToPath(new URL('../page.tsx', import.meta.url)),
  'utf8',
);

describe('chat page opens conversations at the bottom', () => {
  it('does not anchor the initial viewport on the last user message', () => {
    expect(pageSource).not.toMatch(/lastIndexOf\('user'\)/);
  });

  it('positions the thread through the shared bottom pin', () => {
    expect(pageSource).toMatch(/@\/lib\/chat\/conversationScroll/);
    expect(pageSource).toMatch(/positionConversationAtBottom\(\)/);
  });
});
