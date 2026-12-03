/**
 * Applying a model enablement change (#273).
 *
 * Ticking a model is the save: the tick writes through `modelRepository.setEnablement`
 * immediately, every open screen hears about it, and any selection that was sending with
 * a model the user just switched off stops using it - the current conversation ends up
 * with no model, the global default is cleared, and one toast names how many went off.
 * Ticking a model nobody is using touches nothing else.
 *
 * None of this is a request: enablement is a decision about rows already on disk, so a
 * model turned back on costs one write and no round trip to the provider.
 */
import { toast } from '@/components/ui/sonner';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import { specializedStorage } from '@/lib/storage';
import { useChatStore } from '@/store/chatStore';
import { useLocaleStore } from '@/store/localeStore';
import { modelRepository } from '../ModelRepository';
import {
  applyModelEnablementOperation,
  type ModelEnablementBulkOperation,
  type ModelEnablementRecord,
} from '../modelEnablement';
import type { ModelEntity } from '../types';

/**
 * What one interaction asks for: explicit ids with a flag, or one bulk operation over
 * the rows currently in view. `modelIds` on a bulk operation is the filtered view, so
 * the ids scrolled out of sight keep whatever they recorded.
 */
export type ModelEnablementChange =
  | { kind: 'models'; modelIds: readonly string[]; enabled: boolean }
  | {
      kind: 'bulk';
      operation: ModelEnablementBulkOperation;
      modelIds?: readonly string[];
    };

export interface ModelEnablementOutcome {
  /** ids this change took from on to off, in the order of the stored list */
  turnedOff: string[];
  clearedCurrentModel: boolean;
  clearedDefault: boolean;
}

export interface ModelEnablementChangedDetail {
  providerName: string;
  /** every id the write decided about, so a screen can re-read just those rows */
  modelIds: string[];
}

export class ApplyModelEnablementUseCase {
  async execute(
    providerName: string,
    change: ModelEnablementChange,
  ): Promise<ModelEnablementOutcome> {
    const rows = (await modelRepository.get(providerName)) ?? [];
    const entries = planEntries(rows, change);
    const outcome: ModelEnablementOutcome = {
      turnedOff: [],
      clearedCurrentModel: false,
      clearedDefault: false,
    };
    if (Object.keys(entries).length === 0) return outcome;

    // What the change actually took off: an id already off is not counted again, so the
    // toast does not claim a model the user had switched off earlier.
    const off = new Set(
      Object.keys(entries).filter((modelId) => entries[modelId] === false),
    );
    const turnedOff = rows
      .filter((row) => row.enabled === true && off.has(row.name))
      .map((row) => row.name);

    await modelRepository.setEnablement(providerName, entries);

    if (turnedOff.length) {
      outcome.turnedOff = turnedOff;
      outcome.clearedCurrentModel = await clearConversationModel(
        providerName,
        turnedOff,
      );
      outcome.clearedDefault = await clearDefaultModel(providerName, turnedOff);
    }

    // Published last, so a screen that re-reads on hearing about it never sees a change
    // half applied. The repository has its own subscribers, but they get the provider
    // name only; the ids are what lets a row-level list re-read the rows that moved.
    publishEnablementChange({ providerName, modelIds: Object.keys(entries) });

    if (outcome.clearedCurrentModel || outcome.clearedDefault) {
      toast.info(
        formatClearedMessage(
          useLocaleStore.getState().locale,
          turnedOff.length,
        ),
      );
    }

    return outcome;
  }
}

/**
 * The write for one change.
 *
 * A bulk operation is decided by `applyModelEnablementOperation` over the view, because
 * it has to flip the ticks the user is looking at; explicit ids are already a decision.
 */
function planEntries(
  rows: readonly ModelEntity[],
  change: ModelEnablementChange,
): ModelEnablementRecord {
  if (change.kind === 'models') {
    return Object.fromEntries(
      change.modelIds.map((modelId) => [modelId, change.enabled]),
    );
  }
  const view = change.modelIds ? new Set(change.modelIds) : null;
  return applyModelEnablementOperation(
    rows.filter((row) => !view || view.has(row.name)),
    change.operation,
  );
}

/**
 * Drop the model the current conversation is sending with.
 *
 * The conversation row is what the send path reads, so the row decides. When it points at
 * a model that just went off, both records go - the row, and the per-conversation pick in
 * `model-usage.json` that the chooser reads first - so the conversation really ends up
 * with no model instead of falling back onto the tick that was just turned off.
 */
async function clearConversationModel(
  providerName: string,
  turnedOff: readonly string[],
): Promise<boolean> {
  const { currentConversationId, conversations, updateConversation } =
    useChatStore.getState();
  const conversation = conversations.find(
    (conversation) => conversation.id === currentConversationId,
  );
  if (!conversation || conversation.model_provider !== providerName)
    return false;
  if (!conversation.model_id || !turnedOff.includes(conversation.model_id))
    return false;

  await updateConversation(conversation.id, {
    model_id: '',
    // The row type spells "no provider" an absent value, the same way the model-change
    // path clears it; the column itself ends up NULL either way.
    model_provider: undefined,
    model_full_id: '',
  });
  await specializedStorage.models.removeConversationSelectedModel(
    conversation.id,
  );
  return true;
}

/** Drop the global default when it is one of the models that went off. */
async function clearDefaultModel(
  providerName: string,
  turnedOff: readonly string[],
): Promise<boolean> {
  const pair = await specializedStorage.models.getLastSelectedModelPair();
  if (
    !pair ||
    pair.provider !== providerName ||
    !turnedOff.includes(pair.modelId)
  ) {
    return false;
  }
  await specializedStorage.models.removeLastSelectedModelPair();
  return true;
}

/** One toast, naming the count, for however many selections the change invalidated. */
function formatClearedMessage(locale: Locale, turnedOffCount: number): string {
  const key =
    turnedOffCount === 1
      ? 'modelEnablement.cleared.one'
      : 'modelEnablement.cleared.other';
  return translate(locale, key).replace('{0}', String(turnedOffCount));
}

/**
 * In-process listeners, not a DOM event: the panel, the chat chooser and the settings
 * list are all in this document, so a plain subscription reaches every one of them
 * wherever the tick came from.
 */
const enablementListeners = new Set<
  (detail: ModelEnablementChangedDetail) => void
>();

function publishEnablementChange(detail: ModelEnablementChangedDetail): void {
  enablementListeners.forEach((listener) => listener(detail));
}

/** Subscribe to enablement writes; returns the unsubscribe. */
export function onModelEnablementChanged(
  listener: (detail: ModelEnablementChangedDetail) => void,
): () => void {
  enablementListeners.add(listener);
  return () => {
    enablementListeners.delete(listener);
  };
}

export const applyModelEnablementUseCase = new ApplyModelEnablementUseCase();
