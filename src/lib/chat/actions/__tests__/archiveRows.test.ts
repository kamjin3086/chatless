import { expect, it } from 'vitest';
import { parseArchiveRows } from '@/lib/historyService';

it('turns archive JSON columns into data and keeps malformed evidence intact', () => {
  expect(
    parseArchiveRows(
      [
        {
          id: 'run',
          payload: '{"tool":"search","ok":false}',
          metadata: '{}',
          raw: '{bad',
        },
        { id: 'plain', payload: { already: 'parsed' } },
      ],
      ['payload', 'metadata', 'raw'],
    ),
  ).toEqual([
    {
      id: 'run',
      payload: { tool: 'search', ok: false },
      metadata: {},
      raw: '{bad',
    },
    { id: 'plain', payload: { already: 'parsed' } },
  ]);
});
