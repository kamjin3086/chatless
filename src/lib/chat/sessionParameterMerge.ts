import type { ModelParameters } from '@/types/model-params';
import {
  type ThinkingChoice,
  readThinkingChoice,
} from '@/lib/chat/thinkingScope';

/**
 * What a conversation says about the thinking level: follow the model default, refuse
 * to send one at all, or pick one for this conversation only. Kept as pure functions so
 * the tri-state is testable instead of being implied by widget state.
 *
 * The tri-state itself lives in `thinkingScope`, because #100 added two more scopes that
 * read it the same way; a second copy here would be the duplicate-list mistake again.
 */
export type SessionThinkingChoice = ThinkingChoice;
export { readThinkingChoice as readSessionThinkingChoice };

export function withSessionThinkingChoice(
  sessionParameters: ModelParameters,
  choice: SessionThinkingChoice,
): ModelParameters;
export function withSessionThinkingChoice(
  sessionParameters: Partial<ModelParameters>,
  choice: SessionThinkingChoice,
): Partial<ModelParameters>;
export function withSessionThinkingChoice(
  sessionParameters: Partial<ModelParameters>,
  choice: SessionThinkingChoice,
): Partial<ModelParameters> {
  const next: Partial<ModelParameters> = { ...sessionParameters };
  if (choice === 'inherit') {
    delete next.enableThinkingLevel;
  } else if (choice === 'suppress') {
    next.enableThinkingLevel = false;
  } else {
    next.enableThinkingLevel = true;
    next.thinkingLevel = choice;
  }
  return next;
}
