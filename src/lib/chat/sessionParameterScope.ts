/**
 * What a conversation says about one managed field, in the dialog's vocabulary: follow
 * the model, carry its own value, or refuse to send. The stored shape is the same
 * flag-and-value pair the send path decides from, so every read here delegates to
 * `chooseManagedParameter` - the dialog cannot grow a meaning the wire does not have.
 *
 * The bag this module writes stays sparse on purpose (#140): a field the conversation
 * has no opinion about is carried by the key being absent, never by a copy of the
 * model's or the system's defaults.
 */
import {
  chooseManagedParameter,
  ModelParametersService,
} from '@/lib/model-parameters';
import { MODEL_PARAMETER_FLAGS } from '@/types/model-params';
import type {
  ModelParameterFlagRow,
  ModelParameterPatch,
  ModelParameters,
} from '@/types/model-params';

/** The conversation's opinion about one managed field. */
export type SessionFieldChoice = 'inherit' | 'custom' | 'suppress';

/** Where the value a field shows came from. `none` is a refusal: nothing is sent. */
export type SessionFieldSource = 'session' | 'model' | 'default' | 'none';

export interface SessionFieldView {
  choice: SessionFieldChoice;
  source: SessionFieldSource;
  /**
   * What the editor shows: the session's own value when it chose one, otherwise what
   * the model would send, otherwise the row's default as a starting point. `undefined`
   * only for a refusal, where there is no value to show.
   */
  value: unknown;
  /** True when nothing in force would put this field on the wire. */
  sendsNothing: boolean;
}

/** The registry row for a managed value key, or undefined for an unknown one. */
export function findModelParameterRow(
  value: string,
): ModelParameterFlagRow | undefined {
  return MODEL_PARAMETER_FLAGS.find((row) => row.value === value);
}

/**
 * The dialog's read of one field's opinion. It is `chooseManagedParameter` in the
 * session scope wearing different words: a refusal is `omit`, a value is `set`, and
 * everything else - including a bare value equal to the default - is silence.
 */
export function readSessionFieldChoice(
  session: ModelParameterPatch,
  row: ModelParameterFlagRow,
): SessionFieldChoice {
  const choice = chooseManagedParameter(row, session, 'session');
  if (choice.kind === 'omit') return 'suppress';
  if (choice.kind === 'set') return 'custom';
  return 'inherit';
}

/**
 * The write side: returns a new bag, never mutating the input, so a superseded patch
 * in flight cannot be edited under the send path's feet. A "custom" value the row
 * cannot put on the wire (an empty stop list, the `none` format, the `auto` level)
 * normalizes to silence instead of storing a pair the send path would read as
 * "inherit" while a screen claimed "custom".
 */
export function withSessionFieldChoice(
  session: ModelParameterPatch,
  row: ModelParameterFlagRow,
  choice: SessionFieldChoice,
  value?: unknown,
): ModelParameterPatch {
  const next: Record<string, unknown> = {
    ...(session as Record<string, unknown>),
  };
  const valueKey = row.value as string;
  const flagKey = row.flag as string;
  if (choice === 'inherit') {
    delete next[valueKey];
    delete next[flagKey];
    return next as ModelParameterPatch;
  }
  if (choice === 'suppress') {
    delete next[valueKey];
    next[flagKey] = false;
    return next as ModelParameterPatch;
  }
  const wire = row.wire ? row.wire(value) : value;
  if (wire === undefined) {
    delete next[valueKey];
    delete next[flagKey];
    return next as ModelParameterPatch;
  }
  next[flagKey] = true;
  next[valueKey] = value;
  return next as ModelParameterPatch;
}

/**
 * The value "Custom" starts from. The conversation's own committed value wins -
 * an edit made while the panel was open must survive the choice change instead of
 * being replaced by the model's inherited value. Only when the session carries no
 * value at all does the model's, then the caller's seed, then the row default.
 */
export function pickCustomChoiceValue(
  row: ModelParameterFlagRow,
  model: ModelParameterPatch | null | undefined,
  session: ModelParameterPatch,
  customValue?: unknown,
): unknown {
  const view = sessionFieldView(model, session, row);
  if (!view.sendsNothing) return view.value;
  if (view.choice === 'suppress') {
    const inherited = sessionFieldView(model, {}, row);
    if (!inherited.sendsNothing) return inherited.value;
  }
  return customValue ?? row.defaultValue;
}

/**
 * What one field shows and where it came from. The model side is read with the same
 * per-row rule a send uses, so "follow the model" always means the model's actual
 * opinion about this row, not a guess from the row's defaults.
 *
 * Under "inherit" the view follows the merge's own resolution order, because the
 * send path does not only read flat switches: the session's advanced JSON wins
 * over the model's flat choice, and the model's advanced JSON survives a row the
 * flat bag says nothing about. A present `0` or `false` is a value like any other.
 * The view is display only - nothing here is copied into the stored patch.
 */
export function sessionFieldView(
  model: ModelParameterPatch | null | undefined,
  session: ModelParameterPatch,
  row: ModelParameterFlagRow,
): SessionFieldView {
  const choice = readSessionFieldChoice(session, row);
  if (choice === 'suppress') {
    return { choice, source: 'none', value: undefined, sendsNothing: true };
  }
  if (choice === 'custom') {
    return {
      choice,
      source: 'session',
      value: (session as Record<string, unknown>)[row.value as string],
      sendsNothing: false,
    };
  }
  const option = row.option;
  const sessionJson = (
    session as { advancedOptions?: Record<string, unknown> } | undefined
  )?.advancedOptions;
  if (
    sessionJson &&
    Object.prototype.hasOwnProperty.call(sessionJson, option)
  ) {
    return {
      choice,
      source: 'session',
      value: sessionJson[option],
      sendsNothing: false,
    };
  }
  const inherited = chooseManagedParameter(row, model ?? {}, 'model');
  if (inherited.kind === 'set') {
    return {
      choice,
      source: 'model',
      value: inherited.value,
      sendsNothing: false,
    };
  }
  const modelJson = (
    model as { advancedOptions?: Record<string, unknown> } | null | undefined
  )?.advancedOptions;
  if (modelJson && Object.prototype.hasOwnProperty.call(modelJson, option)) {
    return {
      choice,
      source: 'model',
      value: modelJson[option],
      sendsNothing: false,
    };
  }
  return {
    choice,
    source: 'default',
    value: row.defaultValue,
    sendsNothing: true,
  };
}

/**
 * The read-only opening move of the dialog: the conversation's stored patch (an empty
 * one when nothing is stored - silence, not a defaults bag) beside the model baseline
 * every inherited value is read from. Loaders must not write; the migration write-back
 * inside the service only fires for a legacy record it had to translate.
 */
export async function loadSessionParameterState(args: {
  conversationId: string;
  providerName: string;
  modelId: string;
}): Promise<{ patch: ModelParameterPatch; model: ModelParameters }> {
  const [session, model] = await Promise.all([
    ModelParametersService.getSessionParameters(args.conversationId),
    ModelParametersService.getModelParameters(args.providerName, args.modelId),
  ]);
  return { patch: session ?? {}, model };
}
