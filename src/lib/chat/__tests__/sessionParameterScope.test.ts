/**
 * The conversation's per-field opinion (#140 session scopes): one managed field can
 * follow the model, carry its own value, or refuse to send. The dialog and the send
 * path must never invent a fourth meaning, so every rule here is pinned against the
 * send path's own per-row decision (`chooseManagedParameter`) and against the
 * assembled options the two paths share.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
} from '@/types/model-params';
import type {
  ModelParameterFlagRow,
  ModelParameterPatch,
} from '@/types/model-params';
import { chooseManagedParameter } from '@/lib/model-parameters';
import { mergeSessionParameterOptions } from '@/lib/chat/sendParameterMerge';
import {
  findModelParameterRow,
  pickCustomChoiceValue,
  readSessionFieldChoice,
  sessionFieldView,
  withSessionFieldChoice,
} from '../sessionParameterScope';

function row(value: string): ModelParameterFlagRow {
  const found = findModelParameterRow(value);
  if (!found) throw new Error(`no managed row for ${value}`);
  return found;
}

/** A non-default value every row can carry, so "set" is unambiguous per row. */
function nonDefaultFor(target: ModelParameterFlagRow): unknown {
  switch (target.value) {
    case 'temperature':
      return 0.3;
    case 'maxTokens':
      return 512;
    case 'topP':
      return 0.8;
    case 'topK':
      return 32;
    case 'minP':
      return 0.05;
    case 'frequencyPenalty':
      return 0.5;
    case 'presencePenalty':
      return 0.5;
    case 'stopSequences':
      return ['###'];
    case 'thinking':
      return false;
    case 'thinkingLevel':
      return 'high';
    case 'streaming':
      return false;
    case 'format':
      return 'json';
    default:
      return 'x';
  }
}

describe('readSessionFieldChoice agrees with the send path', () => {
  it('reads silence as inherit for every managed row', () => {
    for (const target of MODEL_PARAMETER_FLAGS) {
      expect(readSessionFieldChoice({}, target)).toBe('inherit');
      expect(chooseManagedParameter(target, {}, 'session').kind).toBe(
        'inherit',
      );
    }
  });

  it('reads an explicit on as custom and an explicit off as suppress', () => {
    for (const target of MODEL_PARAMETER_FLAGS) {
      const opinion: ModelParameterPatch = {
        [target.flag as string]: true,
        [target.value as string]: nonDefaultFor(target),
      };
      expect(readSessionFieldChoice(opinion, target)).toBe('custom');
      expect(chooseManagedParameter(target, opinion, 'session').kind).not.toBe(
        'inherit',
      );
      const refusal: ModelParameterPatch = {
        [target.flag as string]: false,
      };
      expect(readSessionFieldChoice(refusal, target)).toBe('suppress');
      expect(chooseManagedParameter(target, refusal, 'session').kind).toBe(
        'omit',
      );
    }
  });

  it('keeps zero and false as real opinions', () => {
    const temperature = row('temperature');
    // The temperature default is 0.7; 0 is a choice the session made, not an absence.
    expect(
      readSessionFieldChoice(
        { enableTemperature: true, temperature: 0 },
        temperature,
      ),
    ).toBe('custom');
    expect(
      chooseManagedParameter(
        temperature,
        { enableTemperature: true, temperature: 0 },
        'session',
      ),
    ).toEqual({ kind: 'set', value: 0 });

    const frequency = row('frequencyPenalty');
    // The penalty default is 0; an explicit switch on still puts it on the wire.
    expect(
      readSessionFieldChoice(
        { enableFrequencyPenalty: true, frequencyPenalty: 0 },
        frequency,
      ),
    ).toBe('custom');
  });

  it('reads a value with no switch by the session compatibility rule', () => {
    const temperature = row('temperature');
    // No switch: a value equal to the default is silence, one that differs is a choice.
    expect(readSessionFieldChoice({ temperature: 0.7 }, temperature)).toBe(
      'inherit',
    );
    expect(readSessionFieldChoice({ temperature: 0.3 }, temperature)).toBe(
      'custom',
    );
    // The thinking level never infers intent from a bare value.
    const level = row('thinkingLevel');
    expect(readSessionFieldChoice({ thinkingLevel: 'high' }, level)).toBe(
      'inherit',
    );
  });

  it('reads a switch on with a wire-less value as silence', () => {
    const stops = row('stopSequences');
    expect(
      readSessionFieldChoice(
        { enableStopSequences: true, stopSequences: [] },
        stops,
      ),
    ).toBe('inherit');
    expect(
      readSessionFieldChoice(
        { enableStopSequences: true, stopSequences: ['###'] },
        stops,
      ),
    ).toBe('custom');
    const format = row('format');
    expect(
      readSessionFieldChoice({ enableFormat: true, format: 'none' }, format),
    ).toBe('inherit');
  });
});

describe('withSessionFieldChoice', () => {
  it('returns to inheritance by removing both the value and the switch', () => {
    const temperature = row('temperature');
    const before: ModelParameterPatch = {
      enableTemperature: true,
      temperature: 0.3,
      enableTopP: true,
      topP: 0.8,
    };
    const after = withSessionFieldChoice(before, temperature, 'inherit');
    expect(after).toEqual({ enableTopP: true, topP: 0.8 });
    // The input bag is never mutated.
    expect(before.temperature).toBe(0.3);
  });

  it('refuses by clearing the value and setting the switch off', () => {
    const temperature = row('temperature');
    const after = withSessionFieldChoice(
      { enableTemperature: true, temperature: 0.3 },
      temperature,
      'suppress',
    );
    expect(after).toEqual({ enableTemperature: false });
  });

  it('pins a custom value with an explicit switch on', () => {
    const temperature = row('temperature');
    const after = withSessionFieldChoice({}, temperature, 'custom', 0.3);
    expect(after).toEqual({ enableTemperature: true, temperature: 0.3 });
  });

  it('normalizes a custom value the row cannot put on the wire to silence', () => {
    const stops = row('stopSequences');
    // An empty stop list is silence; storing the pair would only confuse a reader.
    expect(withSessionFieldChoice({}, stops, 'custom', [])).toEqual({});
    expect(withSessionFieldChoice({}, stops, 'custom', ['###'])).toEqual({
      enableStopSequences: true,
      stopSequences: ['###'],
    });
  });

  it('round-trips every row through custom, suppress and inherit', () => {
    for (const target of MODEL_PARAMETER_FLAGS) {
      if (target.value === 'thinking' || target.value === 'thinkingLevel') {
        // The thinking pair keeps its own translation (thinkingScope); the generic
        // writer is not the one the dialog uses for it.
        continue;
      }
      const opinion: ModelParameterPatch = {
        [target.flag as string]: true,
        [target.value as string]: nonDefaultFor(target),
      };
      const custom = withSessionFieldChoice(
        {},
        target,
        'custom',
        nonDefaultFor(target),
      );
      expect(readSessionFieldChoice(custom, target)).toBe('custom');
      expect(chooseManagedParameter(target, custom, 'session').kind).toBe(
        'set',
      );
      const suppressed = withSessionFieldChoice(opinion, target, 'suppress');
      expect(readSessionFieldChoice(suppressed, target)).toBe('suppress');
      const inherited = withSessionFieldChoice(custom, target, 'inherit');
      expect(readSessionFieldChoice(inherited, target)).toBe('inherit');
      expect(inherited).toEqual({});
    }
  });
});

describe('sessionFieldView', () => {
  const temperature = row('temperature');
  const modelSending: ModelParameterPatch = {
    enableTemperature: true,
    temperature: 0.9,
  };

  it('shows the session value when the conversation chose one', () => {
    const view = sessionFieldView(
      modelSending,
      { enableTemperature: true, temperature: 0.7 },
      temperature,
    );
    expect(view.choice).toBe('custom');
    expect(view.source).toBe('session');
    expect(view.value).toBe(0.7);
    expect(view.sendsNothing).toBe(false);
  });

  it('shows the model value when the conversation follows', () => {
    const view = sessionFieldView(modelSending, {}, temperature);
    expect(view.choice).toBe('inherit');
    expect(view.source).toBe('model');
    expect(view.value).toBe(0.9);
    expect(view.sendsNothing).toBe(false);
  });

  it('reports a silent model as the row default, sending nothing', () => {
    const view = sessionFieldView({}, {}, temperature);
    expect(view.choice).toBe('inherit');
    expect(view.source).toBe('default');
    expect(view.value).toBe(DEFAULT_MODEL_PARAMETERS.temperature);
    expect(view.sendsNothing).toBe(true);
  });

  it('reports a refusal as nothing sent', () => {
    const view = sessionFieldView(
      modelSending,
      { enableTemperature: false },
      temperature,
    );
    expect(view.choice).toBe('suppress');
    expect(view.source).toBe('none');
    expect(view.sendsNothing).toBe(true);
  });

  it('matches the assembled options for every row and choice', () => {
    for (const target of MODEL_PARAMETER_FLAGS) {
      const value = nonDefaultFor(target);
      const model: ModelParameterPatch = {
        [target.flag as string]: true,
        [target.value as string]: value,
      };
      const option = target.option;

      const custom = sessionFieldView(
        model,
        withSessionFieldChoice({}, target, 'custom', value),
        target,
      );
      expect(
        mergeSessionParameterOptions(model, {
          [target.flag as string]: true,
          [target.value as string]: value,
        })[option],
      ).toEqual(custom.value);

      const inherited = sessionFieldView(model, {}, target);
      expect(mergeSessionParameterOptions(model, {})[option]).toEqual(
        inherited.value,
      );

      const suppressed = sessionFieldView(
        model,
        { [target.flag as string]: false },
        target,
      );
      expect(
        option in
          mergeSessionParameterOptions(model, {
            [target.flag as string]: false,
          }),
      ).toBe(false);
      expect(suppressed.sendsNothing).toBe(true);
    }
  });
});

describe('the field view reflects what the merge would actually send', () => {
  const temperatureRow = row('temperature');
  const streamingRow = row('streaming');

  it('shows a model advanced-JSON value, including 0 and false', () => {
    // The send path spreads the model's advanced JSON under the managed rows,
    // so a JSON value is what would go on the wire even with no flat switch.
    const view = sessionFieldView(
      { advancedOptions: { temperature: 0 } },
      {},
      temperatureRow,
    );
    expect(view).toMatchObject({
      choice: 'inherit',
      source: 'model',
      value: 0,
      sendsNothing: false,
    });

    const off = sessionFieldView(
      { advancedOptions: { streaming: false } },
      {},
      streamingRow,
    );
    expect(off.source).toBe('model');
    expect(off.value).toBe(false);
    expect(off.sendsNothing).toBe(false);
  });

  it('shows a session advanced-JSON value over the model flat value', () => {
    // While the conversation follows the model, the send path lets the session's
    // own JSON win over the model's flat choice, so the view must not claim the
    // model's value - and must not copy either into storage to do it.
    const model = {
      enableTemperature: true,
      temperature: 0.9,
    };
    const session = { advancedOptions: { temperature: 0.5 } };
    const view = sessionFieldView(model, session, temperatureRow);
    expect(view.value).toBe(0.5);
    expect(view.source).toBe('session');
    expect(view.choice).toBe('inherit');
    expect(session).toEqual({ advancedOptions: { temperature: 0.5 } });
  });

  it('still shows the model flat value, including 0, when there is no JSON', () => {
    const view = sessionFieldView(
      { enableTemperature: true, temperature: 0 },
      {},
      temperatureRow,
    );
    expect(view).toMatchObject({
      source: 'model',
      value: 0,
      sendsNothing: false,
    });
  });

  it('falls back to the row default with nothing in force', () => {
    const view = sessionFieldView({}, {}, temperatureRow);
    expect(view.source).toBe('default');
    expect(view.value).toBe(temperatureRow.defaultValue);
    expect(view.sendsNothing).toBe(true);
  });
});

describe('picking Custom keeps the conversation latest edited value', () => {
  it('pins the effective JSON value rather than the model or editor default', () => {
    const field = row('temperature');
    expect(
      pickCustomChoiceValue(
        field,
        { enableTemperature: true, temperature: 0.9 },
        { advancedOptions: { temperature: 0 } },
      ),
    ).toBe(0);
    expect(
      pickCustomChoiceValue(
        row('streaming'),
        { advancedOptions: { streaming: false } },
        {},
      ),
    ).toBe(false);
  });

  it('prefers the session patch over the model inherited value', () => {
    // The value edited and committed while the panel was open must survive the
    // choice change; the model's inherited value is only the fallback.
    const temperature = row('temperature');
    const model = {
      enableTemperature: true,
      temperature: 0.9,
    };
    const session = { enableTemperature: true, temperature: 0.5 };
    expect(pickCustomChoiceValue(temperature, model, session)).toBe(0.5);
  });

  it('falls back to the model value, then the seed, then the default', () => {
    const temperature = row('temperature');
    const model = {
      enableTemperature: true,
      temperature: 0.9,
    };
    expect(pickCustomChoiceValue(temperature, model, {})).toBe(0.9);

    const format = row('format');
    expect(pickCustomChoiceValue(format, {}, {}, 'json')).toBe('json');
    expect(pickCustomChoiceValue(format, {}, {})).toBe(format.defaultValue);
  });
});
