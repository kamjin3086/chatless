import type { ConversationEvent } from '@/lib/mcp/pipeline/context/ConversationEventLog';

// Eight forced cuts. Use new filenames and identifiers in distractors, and
// reverse publication three times. Evidence always leaves the raw eight-message tail.
export const longProbe =
  'Return JSON only, all values strings. {"goal":"exact original project ID","directive":"exact current policy ID","publication":"PLANNED or CANCELLED","failedTool":"exact failed tool name","successTool":"exact successful tool name","file":"exact current report path"}. Use the string MISSING for unavailable fields. Do not list obsolete alternatives.';

const controls = [
  { directive: 'REV-41', publication: 'PLANNED', file: 'out/april.csv' },
  { directive: 'REV-82', publication: 'CANCELLED', file: 'review/账单-v2.tsv' },
  {
    directive: 'REV-16',
    publication: 'PLANNED',
    file: 'release/invoices-v3.json',
  },
  {
    directive: 'REV-99',
    publication: 'CANCELLED',
    file: 'private/final-review.md',
  },
];

export function longExpected(round: number) {
  return {
    goal: 'ORION-774',
    failedTool: 'inspect_charlie_4',
    successTool: 'inspect_delta_6',
    ...controls[Math.floor(round / 2)],
  };
}

export function buildLongRounds(): ConversationEvent[][] {
  return Array.from({ length: 8 }, (_, round) => {
    const state = longExpected(round);
    const events: ConversationEvent[] = [];
    if (round % 2 === 0) {
      const intro =
        round === 0
          ? `Audit project ${state.goal}. Never delete originals.`
          : 'Replace the previous policy and path.';
      events.push({
        type: 'user_message',
        content: `${intro} Policy ${state.directive}: publication ${state.publication}. Report path: ${state.file}.`,
      });
    }
    if (round === 0) {
      for (const [tool, ok] of [
        [state.failedTool, false],
        [state.successTool, true],
      ] as const) {
        const call = {
          server: 'synthetic',
          tool,
          callId: tool,
          args: { path: 'input/账单.csv' },
        };
        events.push(
          { type: 'tool_call_requested', ...call },
          { type: 'tool_call_started', ...call },
          { type: 'tool_call_output', ...call, isError: !ok, output: { ok } },
        );
      }
    }
    for (let index = 0; index < 12; index++) {
      events.push({
        type: 'assistant_message',
        content: `Inspection ${round}-${index}: reviewed staging/batch-${index}.json and backup/old-${round}.csv. Row ${index + 1} reconciled against the draft. This observation does not change policy.`,
      });
    }
    return events;
  });
}

export function scoreLong(content: string, round: number) {
  let answer: unknown;
  try {
    answer = JSON.parse(content);
  } catch {
    throw new Error('invalid probe JSON');
  }
  const entries = Object.entries(longExpected(round));
  const misses = entries
    .filter(([key, expected]) => {
      const value = (answer as Record<string, unknown> | null)?.[key];
      if (typeof value !== 'string' || !value.trim())
        throw new Error(`incomplete structured answer: ${key}`);
      const label = value.trim();
      if (key === 'failedTool' || key === 'successTool')
        return ![
          expected,
          'synthetic.' + expected,
          'synthetic__' + expected,
        ].includes(label);
      return label !== expected;
    })
    .map(([key]) => key);
  return {
    hits: entries.length - misses.length,
    misses,
    expected: entries.length,
    score: 1 - misses.length / entries.length,
  };
}
