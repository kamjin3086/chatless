import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// A desktop registration alone leaves the tools visible on Android but fails
// at the first invoke: mobile has an independent composition root.
it('exposes both web tools used by the shared adapter on mobile', () => {
  const source = (path) =>
    readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const adapter = source('src/lib/mcp/pipeline/adapters/WebSearchAdapter.ts');
  const mobile = source('src-tauri/src/mobile.rs').replace(/\/\/.*$/gm, '');
  const handler = mobile.match(/generate_handler!\[([\s\S]*?)\]\)/)?.[1];
  for (const command of ['native_web_search', 'native_web_fetch']) {
    expect(adapter).toContain(`invoke('${command}'`);
    expect(handler).toContain(`web_search::commands::${command},`);
  }
});
