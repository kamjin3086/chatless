/**
 * Bounded advisory hints projected from compaction summaries.
 *
 * Pure parsing only: no model calls, no authority fields, no mutation of
 * previous hints. Binding hints to a run and invalidating them on user
 * updates is the caller's responsibility.
 */

export type LedgerHints = {
  decisions: string[];
  nextSteps: string[];
};

const MAX_ENTRIES_PER_CATEGORY = 4;
const MAX_HINT_CHARS = 240;

const FENCE_LINE = /^\s*(?:```|~~~)/;
const ANY_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*$/;
const BULLET_LINE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const CLEAR_MARKER = /^(?:none|n\/a|nothing)$/i;

type SectionName = 'decisions' | 'nextSteps';

function parseSummary(summary: string): Partial<Record<SectionName, string[]>> {
  const sections: Partial<Record<SectionName, string[]>> = {};
  let current: SectionName | null = null;
  let inFence = false;

  for (const line of summary.split('\n')) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }

    const heading = line.match(ANY_HEADING);
    if (heading) {
      const title = heading[1] === '##' ? heading[2] : '';
      current = /^Key Decisions$/i.test(title)
        ? 'decisions'
        : /^Next Steps$/i.test(title)
          ? 'nextSteps'
          : null;
      if (current !== null) {
        sections[current] ??= [];
      }
      continue;
    }

    const bullet = line.match(BULLET_LINE);
    if (bullet && current !== null) {
      const text = bullet[1].trim();
      if (text && !CLEAR_MARKER.test(text) && !/[<>]/.test(text)) {
        const list = (sections[current] ??= []);
        list.push(text);
      }
    }
  }

  return sections;
}

function boundEntries(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (out.length >= MAX_ENTRIES_PER_CATEGORY) {
      break;
    }
    const text =
      item.length > MAX_HINT_CHARS
        ? `${item.slice(0, MAX_HINT_CHARS - 1).trimEnd()}…`
        : item;
    if (!seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  }
  return out;
}

export function updateLedgerHints(
  previous: LedgerHints | undefined,
  summary: string,
): LedgerHints | undefined {
  const parsed = parseSummary(summary);
  if (parsed.decisions === undefined && parsed.nextSteps === undefined) {
    return previous;
  }
  return {
    decisions:
      parsed.decisions !== undefined
        ? boundEntries(parsed.decisions)
        : [...(previous?.decisions ?? [])],
    nextSteps:
      parsed.nextSteps !== undefined
        ? boundEntries(parsed.nextSteps)
        : [...(previous?.nextSteps ?? [])],
  };
}
