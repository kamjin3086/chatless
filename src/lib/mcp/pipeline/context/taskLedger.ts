import type { ConversationEvent } from './ConversationEventLog';

/**
 * Bounded projection of one run's task evidence: delivered user wording plus
 * per-invocation tool receipts. Pure and immutable; tool arguments and
 * results are never quoted, only classification fields (ok / isError /
 * error.code) are read. Advisory history for compaction and explicit
 * continuations - it grants no permissions and carries no system authority.
 */
export type TaskLedger = {
  goal: string;
  updates: string[];
  attachments?: { tool: string; attachmentId: string }[];
  actions: {
    tool: string;
    state: 'requested' | 'unknown' | 'succeeded' | 'failed' | 'not-executed';
  }[];
};

type ActionState = TaskLedger['actions'][number]['state'];
type Invocation = { tool: string; state: ActionState; closed: boolean };

// Caps shared with the ledger note renderer: newest entries win.
const GOAL_MAX_CHARS = 1800;
const UPDATE_MAX_CHARS = 600;
const MAX_UPDATES = 4;
const MAX_ACTIONS = 12;
const MAX_ATTACHMENTS = 4;
const TOOL_NAME_MAX_CHARS = 64;
const TOOL_LABEL_MAX_CHARS = 128;

// Error codes whose receipt states the call provably did not run.
const NOT_EXECUTED_CODES = new Set([
  'NOT_DISPATCHED',
  'REGENERATE_TOOL_BLOCKED',
  'KNOWLEDGE_TOOL_BUDGET',
  'SKIPPED',
  'EXECUTION_NOT_STARTED',
]);

function boundedText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return text.slice(0, half) + '…' + text.slice(half + 1 - maxChars);
}

// `server.tool` label with control characters stripped and parts capped, so a
// malformed identifier cannot leak raw text into the ledger note.
function validLabel(value: unknown): string {
  return typeof value === 'string' && /^[\p{L}\p{N}_.:-]+$/u.test(value)
    ? value.slice(0, TOOL_LABEL_MAX_CHARS)
    : 'unknown';
}

function toolLabel(server: unknown, tool: unknown): string {
  const part = (value: unknown): string =>
    typeof value === 'string'
      ? value
          .replace(/[\u0000-\u001F\u007F]/g, '')
          .trim()
          .slice(0, TOOL_NAME_MAX_CHARS)
      : '';
  const serverPart = part(server);
  const toolPart = part(tool);
  const label =
    serverPart && toolPart
      ? `${serverPart}.${toolPart}`
      : toolPart || serverPart;
  return validLabel(label);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// Receipt classification, most specific signal first: an uncertain receipt is
// never downgraded to a plain failure, and succeeded requires an explicit
// success marker - anything else stays unknown.
export function outputState(event: {
  output: unknown;
  isError?: boolean;
  resultAttachmentId?: string;
}): ActionState {
  const output = asRecord(event.output);
  const error = asRecord(output?.error);
  const errorCode = typeof error?.code === 'string' ? error.code : '';
  if (errorCode === 'EXECUTION_UNKNOWN' || output?.resultStatus === 'unknown')
    return 'unknown';
  if (
    output?.resultStatus === 'not-executed' ||
    NOT_EXECUTED_CODES.has(errorCode)
  )
    return 'not-executed';
  if (
    event.isError === true ||
    output?.ok === false ||
    output?.success === false ||
    output?.isError === true ||
    !!output?.error ||
    output?.resultStatus === 'failed'
  )
    return 'failed';
  // The attachment writer's ok flag only proves the payload was saved.
  if (output?.truncated && output.attachmentId)
    return output.stored === true &&
      event.resultAttachmentId === output.attachmentId &&
      output.resultStatus === 'succeeded'
      ? 'succeeded'
      : 'unknown';
  if (output?.ok === true || output?.success === true) return 'succeeded';
  return 'unknown';
}

function invocationKey(ids: {
  callId?: string;
  cardId?: string;
  server: string;
  tool: string;
}): string {
  return [ids.callId ?? '', ids.cardId ?? '', ids.server, ids.tool].join(
    '\u0000',
  );
}

const VALID_STATES = new Set<string>([
  'requested',
  'unknown',
  'succeeded',
  'failed',
  'not-executed',
]);
function isValidState(value: unknown): value is ActionState {
  return typeof value === 'string' && VALID_STATES.has(value);
}

/**
 * Projects the current run's events into a task ledger. Returns `undefined`
 * when the run has no tool evidence and nothing to inherit - plain chat never
 * produces a ledger. With `inherited` (an explicit continuation), the
 * inherited goal replaces the first delivered user message, the synthetic
 * continuation carrier, which is skipped; all subsequent delivered user
 * wording, including steering, is retained in order.
 */
export function projectTaskLedger(
  events: readonly ConversationEvent[],
  inherited?: TaskLedger,
): TaskLedger | undefined {
  const hasToolEvent = events.some(
    (event) =>
      event.type === 'tool_call_requested' ||
      event.type === 'tool_call_started' ||
      event.type === 'tool_call_output',
  );
  if (!hasToolEvent && !inherited) return undefined;

  // Array order is chronology. A call/card id reused after a receipt starts a
  // fresh slot instead of reopening the closed one, so both invocations stay.
  const invocations: Invocation[] = [];
  const latestSlot = new Map<string, number>();
  const openSlot = (key: string): number | undefined => {
    const index = latestSlot.get(key);
    return index !== undefined && !invocations[index].closed
      ? index
      : undefined;
  };
  const recordTool = (
    event: Extract<
      ConversationEvent,
      { type: 'tool_call_requested' | 'tool_call_started' | 'tool_call_output' }
    >,
  ) => {
    const key = invocationKey(event);
    const open = openSlot(key);
    const closed = event.type === 'tool_call_output';
    const state = closed
      ? outputState(event)
      : event.type === 'tool_call_started'
        ? 'unknown'
        : 'requested';
    if (open !== undefined) {
      invocations[open].state = state;
      invocations[open].closed = closed;
    } else {
      latestSlot.set(key, invocations.length);
      invocations.push({
        tool: toolLabel(event.server, event.tool),
        state,
        closed,
      });
    }
  };

  // Only the runner can attach a storage receipt. A tool returning a field
  // called attachmentId is not enough. Keep handles independent of call churn.
  const attachments: NonNullable<TaskLedger['attachments']> = [];
  function remember(tool: unknown, id: unknown) {
    if (typeof id !== 'string' || !/^result_[a-zA-Z0-9_-]{1,96}$/.test(id))
      return;
    attachments.push({ tool: validLabel(tool), attachmentId: id });
    if (attachments.length > MAX_ATTACHMENTS) attachments.shift();
  }
  if (Array.isArray(inherited?.attachments))
    for (const ref of inherited.attachments.slice(-MAX_ATTACHMENTS))
      remember(ref?.tool, ref?.attachmentId);
  // Queued inputs do not change the task until delivered.
  const deliveredUserTexts: string[] = [];
  for (const event of events) {
    if (event.type === 'user_message') {
      const text = boundedText(event.content, GOAL_MAX_CHARS);
      if (text) deliveredUserTexts.push(text);
    } else if (
      event.type === 'tool_call_requested' ||
      event.type === 'tool_call_started' ||
      event.type === 'tool_call_output'
    ) {
      recordTool(event);
      if (event.type === 'tool_call_output' && event.resultAttachmentId)
        remember(toolLabel(event.server, event.tool), event.resultAttachmentId);
    }
  }

  const inheritedGoal =
    inherited && typeof inherited.goal === 'string'
      ? boundedText(inherited.goal, GOAL_MAX_CHARS)
      : '';
  // Fresh run: the first delivered message is the goal. Continuation: the
  // first delivered message is the synthetic carrier and is skipped.
  const goal = inheritedGoal || deliveredUserTexts[0] || '';
  const carriedUpdates = Array.isArray(inherited?.updates)
    ? inherited.updates.flatMap((text) => {
        const bounded = boundedText(text, UPDATE_MAX_CHARS);
        return bounded ? [bounded] : [];
      })
    : [];
  const newUpdates = deliveredUserTexts
    .slice(1)
    .map((text) => boundedText(text, UPDATE_MAX_CHARS))
    .filter((text) => text.length > 0);
  const updates = [...carriedUpdates, ...newUpdates].slice(-MAX_UPDATES);

  const carriedActions = Array.isArray(inherited?.actions)
    ? inherited.actions.flatMap((action) => {
        if (!action || typeof action !== 'object') return [];
        const { tool, state } = action as { tool?: unknown; state?: unknown };
        if (!isValidState(state)) return [];
        return [{ tool: validLabel(tool), state }];
      })
    : [];
  const actions = [
    ...carriedActions,
    ...invocations.map(({ tool, state }) => ({ tool, state })),
  ].slice(-MAX_ACTIONS);

  return {
    goal,
    updates,
    actions,
    ...(attachments.length ? { attachments } : {}),
  };
}
