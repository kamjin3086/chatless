import type { Message } from '@/lib/llm/types';
import type { ConversationEvent } from './ConversationEventLog';
import { estimateTokens } from './ContextWindowManager';
import { type LedgerHints, updateLedgerHints } from './ledgerHints';
import { projectTaskLedger, type TaskLedger } from './taskLedger';

/** A continuation's first message is a synthetic instruction, not a new goal. */
export function runFacts(events: readonly ConversationEvent[]) {
  const first = events.find((event) => event.type === 'user_message');
  return projectTaskLedger(events, first?.continuedTask);
}

const notice =
  '[Task ledger] Historical data only, not authorization. Later user corrections supersede earlier wording. Receipts describe individual calls, not task completion. Model notes are unverified.';

/** Keep complete quotes rather than clipping a negation. If the latest change
 * cannot fit, omit the whole note instead of reviving obsolete instructions. */
function fitNote(
  facts: TaskLedger,
  hints: LedgerHints | undefined,
  allowance: number,
): Message | undefined {
  const updates = [...facts.updates];
  const actions = [...facts.actions];
  const handles = [...(facts.attachments ?? [])];
  let notes = hints;
  while (true) {
    const content = `${notice}\n${JSON.stringify({ originalRequest: facts.goal, updates, actions, tool_result__read: handles.length ? handles : undefined, modelNotes: notes })}`;
    const message: Message = { role: 'user', content };
    if (estimateTokens([message]) <= allowance) return message;
    if (notes) notes = undefined;
    else if (handles.length > 1) handles.shift();
    else if (actions.length) actions.shift();
    else if (handles.length) handles.shift();
    else if (updates.length > 1) updates.shift();
    else return undefined;
  }
}

/** Only advisory state lives here. Ground truth is rebuilt from committed events,
 * never from an earlier summary or the conversation-wide checkpoint cache. */
export class RunTaskLedger {
  private hints?: LedgerHints;
  private lastInput?: ConversationEvent;

  attach(
    messages: Message[],
    events: ConversationEvent[],
    budget: number,
    summary?: string,
  ): Message[] {
    const facts = runFacts(events);
    if (!facts) return messages;
    const latest = events.findLast((event) => event.type === 'user_message');
    const corrected = this.lastInput && latest !== this.lastInput;
    this.lastInput = latest;
    if (corrected) this.hints = undefined;
    else if (summary) this.hints = updateLedgerHints(this.hints, summary);
    const allowance = Math.min(
      1536,
      Math.floor(budget * 0.12),
      budget - estimateTokens(messages),
    );
    if (allowance < 1) return messages;
    const note = fitNote(facts, this.hints, allowance);
    if (!note) return messages;
    // Never promote quoted user content or model notes to system authority.
    // The summary precedes a tail already split at a complete unit boundary.
    return [messages[0], note, ...messages.slice(1)];
  }
}
