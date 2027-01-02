import { CLOCK_BODY } from '@/lib/llm/providers/__tests__/clockFrames';
import { SCRIPT_RUN_TOOL_DEFINITION } from '@/lib/mcp/nativeTools/androidScript';
import { decodeQwenCall } from '../qwen';

const clockCatalog = [
  {
    name: 'clock__now',
    parameters: {
      type: 'object',
      properties: {
        timezone: { type: 'string' },
        offset: { type: 'integer' },
        ratio: { type: 'number' },
        enabled: { type: 'boolean' },
        note: { type: 'string' },
      },
      required: ['timezone'],
    },
  },
];

const scriptCatalog = [
  {
    name: 'script__run',
    parameters: {
      type: 'object',
      properties: { script: { type: 'string' } },
      required: ['script'],
    },
  },
];

function qwen(qualified: string, parameters: string[]): string {
  const body = parameters.join('\n');
  return `<tool_call>\n<function=${qualified}>\n${body}\n</function>\n</tool_call>`;
}

describe('decodeQwenCall', () => {
  it('decodes the captured CLOCK_BODY with the real script schema', () => {
    const catalog = [
      {
        name: 'script__run',
        parameters: (
          SCRIPT_RUN_TOOL_DEFINITION.input_schema as { schema: unknown }
        ).schema,
      },
    ];
    expect(decodeQwenCall(CLOCK_BODY, catalog)).toEqual({
      server: 'script',
      tool: 'run',
      args: { source: 'clock.now()' },
    });
  });

  it('strips exactly one LF or CRLF on each side of a parameter value', () => {
    const expected = {
      server: 'script',
      tool: 'run',
      args: { script: 'clock.now()' },
    };
    expect(
      decodeQwenCall(
        qwen('script__run', ['<parameter=script>\nclock.now()\n</parameter>']),
        scriptCatalog,
      ),
    ).toEqual(expected);
    expect(
      decodeQwenCall(
        qwen('script__run', [
          '<parameter=script>\r\nclock.now()\r\n</parameter>',
        ]),
        scriptCatalog,
      ),
    ).toEqual(expected);
    expect(
      decodeQwenCall(
        qwen('script__run', [
          '<parameter=script>\n\nclock.now()\n\n</parameter>',
        ]),
        scriptCatalog,
      ),
    ).toEqual({
      server: 'script',
      tool: 'run',
      args: { script: '\nclock.now()\n' },
    });
    expect(
      decodeQwenCall(
        qwen('script__run', [
          '<parameter=script>\r\n\r\nclock.now()\r\n\r\n</parameter>',
        ]),
        scriptCatalog,
      ),
    ).toEqual({
      server: 'script',
      tool: 'run',
      args: { script: '\r\nclock.now()\r\n' },
    });
  });

  it('preserves inner newlines, spaces and code operators in values', () => {
    const source = '  const ok = a<b &&  a  <b;\nconst next = 1; ';
    expect(
      decodeQwenCall(
        qwen('script__run', [`<parameter=script>${source}</parameter>`]),
        scriptCatalog,
      ),
    ).toEqual({ server: 'script', tool: 'run', args: { script: source } });
  });

  it('rejects nested structural tags in values', () => {
    for (const inner of [
      'outer <parameter=source>inner',
      'outer </parameter>',
      'outer <function=script__run>',
      'outer </function>',
      'outer <tool_call>',
      'outer </tool_call>',
    ]) {
      expect(
        decodeQwenCall(
          qwen('script__run', [`<parameter=script>${inner}</parameter>`]),
          scriptCatalog,
        ),
      ).toBeNull();
    }
  });
  it('decodes a qualified string call, preserving the value exactly', () => {
    const raw = qwen('clock__now', [
      '<parameter=timezone>Asia/Shanghai</parameter>',
      '<parameter=note>a < b && c > "d" {"json": true} ☃</parameter>',
    ]);
    expect(decodeQwenCall(raw, clockCatalog)).toEqual({
      server: 'clock',
      tool: 'now',
      args: {
        timezone: 'Asia/Shanghai',
        note: 'a < b && c > "d" {"json": true} ☃',
      },
    });
  });

  it('keeps a numeric-looking string property as a string', () => {
    const raw = qwen('clock__now', ['<parameter=timezone>123</parameter>']);
    expect(decodeQwenCall(raw, clockCatalog)).toEqual({
      server: 'clock',
      tool: 'now',
      args: { timezone: '123' },
    });
  });

  it('validates integer, number and boolean properties from the schema', () => {
    const raw = qwen('clock__now', [
      '<parameter=timezone>UTC</parameter>',
      '<parameter=offset>-5</parameter>',
      '<parameter=ratio>1.5e3</parameter>',
      '<parameter=enabled>true</parameter>',
    ]);
    expect(decodeQwenCall(raw, clockCatalog)).toEqual({
      server: 'clock',
      tool: 'now',
      args: { timezone: 'UTC', offset: -5, ratio: 1500, enabled: true },
    });
  });

  it('preserves a multi-line script value exactly, including indentation', () => {
    const raw = qwen('script__run', [
      '<parameter=script>first\n  indented\nthird</parameter>',
    ]);
    expect(decodeQwenCall(raw, scriptCatalog)).toEqual({
      server: 'script',
      tool: 'run',
      args: { script: 'first\n  indented\nthird' },
    });
  });

  it('accepts zero parameters when the schema declares no properties', () => {
    const catalog = [
      { name: 'clock__now', parameters: { type: 'object', properties: {} } },
    ];
    expect(decodeQwenCall(qwen('clock__now', []), catalog)).toEqual({
      server: 'clock',
      tool: 'now',
      args: {},
    });
  });

  it('tolerates one leading and one trailing LF or CRLF line', () => {
    const inner = qwen('clock__now', ['<parameter=timezone>UTC</parameter>']);
    const expected = {
      server: 'clock',
      tool: 'now',
      args: { timezone: 'UTC' },
    };
    expect(decodeQwenCall(`\n${inner}\n`, clockCatalog)).toEqual(expected);
    expect(decodeQwenCall(`\r\n${inner}\r\n`, clockCatalog)).toEqual(expected);
  });

  it('rejects qualified names without exactly one double underscore', () => {
    const params = ['<parameter=timezone>UTC</parameter>'];
    expect(decodeQwenCall(qwen('clocknow', params), clockCatalog)).toBeNull();
    expect(decodeQwenCall(qwen('a__b__c', params), clockCatalog)).toBeNull();
    expect(decodeQwenCall(qwen('__now', params), clockCatalog)).toBeNull();
    expect(decodeQwenCall(qwen('clock__', params), clockCatalog)).toBeNull();
    expect(decodeQwenCall(qwen('Clock__now', params), clockCatalog)).toBeNull();
  });

  it.each(['a__b__c', 'a___b', 'a@__b'])(
    'rejects an ambiguous name even if the catalog contains it: %s',
    (name) => {
      expect(
        decodeQwenCall(qwen(name, []), [
          { name, parameters: { type: 'object', properties: {} } },
        ]),
      ).toBeNull();
    },
  );

  it('rejects unknown tools and ambiguous duplicate catalog entries', () => {
    const params = ['<parameter=timezone>UTC</parameter>'];
    expect(decodeQwenCall(qwen('other__now', params), clockCatalog)).toBeNull();
    expect(
      decodeQwenCall(qwen('clock__now', params), [
        ...clockCatalog,
        ...clockCatalog,
      ]),
    ).toBeNull();
  });

  it('rejects a parameter when the schema is unknown or under-specified', () => {
    const params = ['<parameter=timezone>UTC</parameter>'];
    const raw = qwen('clock__now', params);
    expect(decodeQwenCall(raw, [{ name: 'clock__now' }])).toBeNull();
    expect(
      decodeQwenCall(raw, [
        { name: 'clock__now', parameters: { properties: { timezone: {} } } },
      ]),
    ).toBeNull();
    expect(
      decodeQwenCall(raw, [
        {
          name: 'clock__now',
          parameters: {
            properties: { timezone: { type: ['string', 'null'] } },
          },
        },
      ]),
    ).toBeNull();
    expect(
      decodeQwenCall(raw, [
        {
          name: 'clock__now',
          parameters: { properties: { timezone: { type: 'array' } } },
        },
      ]),
    ).toBeNull();
  });

  it('rejects malformed integer, number and boolean literals instead of coercing', () => {
    const base = '<parameter=timezone>UTC</parameter>';
    for (const bad of ['1.0', '01', '+1', '1e3', 'abc', '']) {
      expect(
        decodeQwenCall(
          qwen('clock__now', [base, `<parameter=offset>${bad}</parameter>`]),
          clockCatalog,
        ),
      ).toBeNull();
    }
    for (const bad of ['.5', '1.', 'NaN', 'Infinity', '0x10', '+1', '']) {
      expect(
        decodeQwenCall(
          qwen('clock__now', [base, `<parameter=ratio>${bad}</parameter>`]),
          clockCatalog,
        ),
      ).toBeNull();
    }
    for (const bad of ['True', '1', 'yes', '']) {
      expect(
        decodeQwenCall(
          qwen('clock__now', [base, `<parameter=enabled>${bad}</parameter>`]),
          clockCatalog,
        ),
      ).toBeNull();
    }
  });

  it('rejects missing required and unknown parameters', () => {
    expect(
      decodeQwenCall(
        qwen('clock__now', ['<parameter=offset>1</parameter>']),
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        qwen('clock__now', [
          '<parameter=timezone>UTC</parameter>',
          '<parameter=surprise>x</parameter>',
        ]),
        clockCatalog,
      ),
    ).toBeNull();
  });

  it('rejects duplicate and unsafe parameter names', () => {
    expect(
      decodeQwenCall(
        qwen('clock__now', [
          '<parameter=timezone>UTC</parameter>',
          '<parameter=timezone>GMT</parameter>',
        ]),
        clockCatalog,
      ),
    ).toBeNull();
    for (const bad of [
      '__proto__',
      'constructor',
      'prototype',
      'a.b',
      'a b',
      '',
    ]) {
      expect(
        decodeQwenCall(
          qwen('clock__now', [
            '<parameter=timezone>UTC</parameter>',
            `<parameter=${bad}>x</parameter>`,
          ]),
          clockCatalog,
        ),
      ).toBeNull();
    }
  });

  it('rejects malformed envelopes and nested tags', () => {
    const good = ['<parameter=timezone>UTC</parameter>'];
    expect(
      decodeQwenCall('<tool_call>\n<function=clock__now>', clockCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(
        `<tool_call>\n<function=clock__now>\n${good[0]}\n</function>`,
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        `<tool_call>\n<function=clock__now>\n${good[0]}\n</function>\n</tool_call>\nprose`,
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        `<tool_call>\n<function=clock__now>\nstray\n${good[0]}\n</function>\n</tool_call>`,
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        qwen('clock__now', [
          '<parameter=timezone><parameter=note>x</parameter></parameter>',
        ]),
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        qwen('clock__now', ['<parameter=timezone>UTC</parameter']),
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        qwen('clock__now', ['<parameter =timezone>UTC</parameter>']),
        clockCatalog,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        `<TOOL_CALL>\n<function=clock__now>\n${good[0]}\n</function>\n</TOOL_CALL>`,
        clockCatalog,
      ),
    ).toBeNull();
  });

  it('rejects more than one envelope line on either side', () => {
    const inner = qwen('clock__now', ['<parameter=timezone>UTC</parameter>']);
    expect(decodeQwenCall(`\n\n${inner}`, clockCatalog)).toBeNull();
    expect(decodeQwenCall(`${inner}\n\n`, clockCatalog)).toBeNull();
  });

  const skillCatalog = [
    {
      name: 'skill__guide',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
        },
        required: [],
      },
    },
  ];

  const hybridFixture =
    '<tool_call>\n<function=use_mcp_tool>\n<parameter=server_name>\nskill\n</parameter>\n<parameter=tool_name>\nguide\n</parameter>\n<parameter=arguments>\n{"id": "android-scripting"}\n</parameter>\n</function>\n</tool_call>';

  function hybrid(params: string[]): string {
    return `<tool_call>\n<function=use_mcp_tool>\n${params.join('\n')}\n</function>\n</tool_call>`;
  }
  const hybridParams = (args: string) => [
    '<parameter=server_name>skill</parameter>',
    '<parameter=tool_name>guide</parameter>',
    `<parameter=arguments>${args}</parameter>`,
  ];

  it('decodes the pinned 207-char hybrid use_mcp_tool fixture', () => {
    expect(hybridFixture).toHaveLength(207);
    expect(hybridFixture.split('\n')).toHaveLength(13);
    expect(decodeQwenCall(hybridFixture, skillCatalog)).toEqual({
      server: 'skill',
      tool: 'guide',
      args: { id: 'android-scripting' },
    });
  });

  it('decodes hybrid calls with typed arguments validated against the schema', () => {
    expect(
      decodeQwenCall(
        hybrid(hybridParams('{"id":"x","name":"y"}')),
        skillCatalog,
      ),
    ).toEqual({
      server: 'skill',
      tool: 'guide',
      args: { id: 'x', name: 'y' },
    });
    const typed = [
      {
        name: 'clock__now',
        parameters: {
          type: 'object',
          properties: {
            timezone: { type: 'string' },
            offset: { type: 'integer' },
            ratio: { type: 'number' },
            enabled: { type: 'boolean' },
          },
          required: ['timezone'],
        },
      },
    ];
    expect(
      decodeQwenCall(
        hybrid([
          '<parameter=server_name>clock</parameter>',
          '<parameter=tool_name>now</parameter>',
          '<parameter=arguments>{"timezone":"UTC","offset":-5,"ratio":1.5,"enabled":true}</parameter>',
        ]),
        typed,
      ),
    ).toEqual({
      server: 'clock',
      tool: 'now',
      args: { timezone: 'UTC', offset: -5, ratio: 1.5, enabled: true },
    });
  });

  it('rejects hybrid duplicate JSON keys, malformed JSON and non-object arguments', () => {
    expect(
      decodeQwenCall(hybrid(hybridParams('{"id":"a","id":"b"}')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('{"id":"a",}')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('["id"]')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('"id"')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('{"__proto__":{}}')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('1e999')), skillCatalog),
    ).toBeNull();
  });

  it('rejects hybrid ambiguous, malformed and schema-mismatched calls', () => {
    // duplicate parameter
    expect(
      decodeQwenCall(
        hybrid([
          ...hybridParams('{}'),
          '<parameter=server_name>skill</parameter>',
        ]),
        skillCatalog,
      ),
    ).toBeNull();
    // missing arguments / extra parameter
    expect(
      decodeQwenCall(hybrid(hybridParams('{}').slice(0, 2)), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(
        hybrid([...hybridParams('{}'), '<parameter=extra>x</parameter>']),
        skillCatalog,
      ),
    ).toBeNull();
    // unknown tool / duplicate catalog entry
    expect(
      decodeQwenCall(hybrid(hybridParams('{}')), [
        ...skillCatalog,
        ...skillCatalog,
      ]),
    ).toBeNull();
    expect(
      decodeQwenCall(
        hybrid([
          '<parameter=server_name>skill</parameter>',
          '<parameter=tool_name>nope</parameter>',
          '<parameter=arguments>{}</parameter>',
        ]),
        skillCatalog,
      ),
    ).toBeNull();
    // schema mismatch: unknown key, wrong type, missing required
    expect(
      decodeQwenCall(hybrid(hybridParams('{"bogus":"x"}')), skillCatalog),
    ).toBeNull();
    expect(
      decodeQwenCall(hybrid(hybridParams('{"id":123}')), skillCatalog),
    ).toBeNull();
    const typed = [
      {
        name: 'clock__now',
        parameters: {
          type: 'object',
          properties: { timezone: { type: 'string' } },
          required: ['timezone'],
        },
      },
    ];
    expect(
      decodeQwenCall(
        hybrid([
          '<parameter=server_name>clock</parameter>',
          '<parameter=tool_name>now</parameter>',
          '<parameter=arguments>{}</parameter>',
        ]),
        typed,
      ),
    ).toBeNull();
    expect(
      decodeQwenCall(
        hybrid([
          '<parameter=server_name>clock</parameter>',
          '<parameter=tool_name>now</parameter>',
          '<parameter=arguments>{"timezone":5}</parameter>',
        ]),
        typed,
      ),
    ).toBeNull();
  });

  it('does not evaluate or unescape string values', () => {
    const raw = qwen('clock__now', [
      '<parameter=timezone>UTC</parameter>',
      '<parameter=note>$(rm -rf /) `id` {{7*7}} &amp; \\n</parameter>',
    ]);
    expect(decodeQwenCall(raw, clockCatalog)).toEqual({
      server: 'clock',
      tool: 'now',
      args: { timezone: 'UTC', note: '$(rm -rf /) `id` {{7*7}} &amp; \\n' },
    });
  });
});
