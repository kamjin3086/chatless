import { describe, expect, test } from 'vitest';
import { filterForDisplay, filterForPersist } from '@/lib/mcp/toolInstruction';
import { ToolChannelParser } from '../ToolChannelParser';
import { createStreamEvent } from '@/lib/llm/types/stream-events';

describe('ToolChannelParser', () => {
  test('并发 stream 实例互不污染', () => {
    const parserA = new ToolChannelParser();
    const parserB = new ToolChannelParser();

    const eventsA = parserA.rewriteEvents([
      createStreamEvent.contentToken('Hello '),
      createStreamEvent.streamComplete(),
    ]);
    const eventsB = parserB.rewriteEvents([
      createStreamEvent.contentToken('World'),
      createStreamEvent.streamComplete(),
    ]);

    expect(eventsA.some((e) => e.type === 'content_token' && e.content === 'Hello ')).toBe(true);
    expect(eventsB.some((e) => e.type === 'content_token' && e.content === 'World')).toBe(true);
  });

  test('工具指令不会泄漏到可见文本', () => {
    const parser = new ToolChannelParser();
    const events = parser.rewriteEvents([
      createStreamEvent.contentToken('prefix '),
      createStreamEvent.contentToken('<use_mcp_tool><server_name>mcp</server_name><tool_name>search</tool_name><arguments>{"q":"x"}</arguments></use_mcp_tool>'),
      createStreamEvent.streamComplete(),
    ]);

    const visible = events
      .filter((e) => e.type === 'content_token')
      .map((e) => e.content)
      .join('');
    expect(visible).toBe('prefix ');
    expect(visible).not.toContain('<use_mcp_tool');
  });

  // #165: the three text-call shapes seen in the field. Each is one fixture at
  // this seam, because the seam is where "the markup is hidden" and "the call is
  // understood" are decided together.
  function runThrough(tokens: string[]) {
    const parser = new ToolChannelParser();
    return parser.rewriteEvents([
      ...tokens.map((content) => createStreamEvent.contentToken(content)),
      createStreamEvent.streamComplete(),
    ]);
  }

  function calls(events: ReturnType<typeof runThrough>) {
    return events.filter((e) => e.type === 'tool_call') as Array<
      Extract<ReturnType<typeof runThrough>[number], { type: 'tool_call' }>
    >;
  }

  function visible(events: ReturnType<typeof runThrough>) {
    return events
      .filter((e) => e.type === 'content_token')
      .map((e) => (e as Extract<ReturnType<typeof runThrough>[number], { type: 'content_token' }>).content)
      .join('');
  }

  const xml = '<use_mcp_tool><server_name>skill</server_name><tool_name>list</tool_name><arguments>{"query":"时钟"}</arguments></use_mcp_tool>';
  const invalid = '<tool_call>not-a-call</tool_call>';

  test('keeps prose on either side of each span under every split and repeated completion', () => {
    for (const pair of [xml + invalid, invalid + xml]) {
      const text = '先看。' + pair + '继续。';
      for (let i = 0; i <= text.length; i++) {
        const events = runThrough([text.slice(0, i), text.slice(i)]);
        expect(visible(events)).toBe('先看。继续。');
        expect(calls(events).filter(e => e.notExecuted).map(e => e.toolCall)).toEqual([invalid]);
        expect(calls(events).filter(e => !e.notExecuted).map(e => e.toolCall)).toEqual([xml]);
      }
    }
  });

  test.each(['`' + xml + '`', '```xml\n' + xml + '\n```', '> ' + xml, '"' + xml + '"', '“' + xml + '”', '<think>' + xml + '</think>'])('never executes quoted or reasoning text: %s', text => {
    const events = runThrough([...text]);
    expect(calls(events)).toHaveLength(0);
    expect(visible(events)).toBe(text);
  });

  test.each([
    '<function=script.run>{"source":"clock.now()"}</function>',
    '<tool_call><function=script.run>{"source":"clock.now()"}</function></tool_call>',
    '<|channel|>commentary to=script.run<|message|>{"source":"clock.now()"}',
    '{"server":"script","tool":"run","args":{"source":"clock.now()"}}',
  ])('keeps legacy complete calls: %s', raw => {
    expect(calls(runThrough([...raw]))).toMatchObject([{parsed:{serverName:'script',toolName:'run',arguments:'{"source":"clock.now()"}'}}]);
  });

  test.each([
    '<tool_call>{"server":"script","tool":"run","args":{"source":"one","source":"two"}}</tool_call>',
    '<|tool_call>call:script__run{bad}<tool_call|>',
    '<function=unqualified>{}</function>',
    '<tool_call><function=script__run><parameter=source>x</parameter></function></tool_call>',
    '<tool_call>{"server":"script","tool":"run","args":[],"arguments":{}}</tool_call>',
  ])('does not rescue ambiguous actions: %s', raw => {
    expect(calls(runThrough([...raw]))).toMatchObject([{notExecuted:true}]);
  });

  test('two completions and a final flush cannot redeliver a truncated candidate', () => {
    const parser = new ToolChannelParser();
    const out = parser.rewriteEvents([createStreamEvent.contentToken('<tool_call>bad'),
      createStreamEvent.streamComplete(), createStreamEvent.streamComplete()]);
    expect(out.map(e => e.type)).toEqual(['tool_call','stream_complete']);
    expect(parser.rewriteEvents([createStreamEvent.streamComplete()])).toEqual([]);
  });

  test.each(['~~', '~~~', '``', '```', '````'])('does not promote examples containing shorter delimiters: %s', mark => {
    const text = mark + 'xml\n' + mark[0] + xml + '\n' + mark + '\n';
    const events = runThrough([...(text + xml)]);
    expect(visible(events)).toBe(text);
    expect(calls(events)).toHaveLength(1);
  });

  test('never treats a JSON string containing a closing tag as the end of an action', () => {
    const query = '</use_mcp_tool>' + '<tool_call>{invalid}</tool_call>';
    expect(calls(runThrough([...xml.replace('时钟',query)]))).toMatchObject([{parsed:{arguments:JSON.stringify({query})}}]);
  });

  test('never joins actions across a hidden reasoning boundary', () => {
    for (const index of [3, xml.indexOf('时钟')]) {
      const events = new ToolChannelParser().rewriteEvents([
        createStreamEvent.contentToken(xml.slice(0,index)),
        createStreamEvent.thinkingStart(undefined),createStreamEvent.thinkingToken('hidden'),createStreamEvent.thinkingEnd(),
        createStreamEvent.contentToken(xml.slice(index)),createStreamEvent.streamComplete(),
      ]);
      expect(calls(events).filter(call => !call.notExecuted)).toHaveLength(0);
    }
  });

  test('literal examples survive both display and persistence cleanup', () => {
    const text = 'Example: `' + xml + '`.';
    expect(filterForDisplay(text)).toBe(text);
    expect(filterForPersist(text)).toBe(text);
  });

  test.each(['<｜DSML｜parameter name="source">one</｜DSML｜parameter><｜DSML｜parameter name="source">two</｜DSML｜parameter>',
    '<｜DSML｜parameter name="source">partial', '<｜DSML｜parameter name="constructor">bad</｜DSML｜parameter>', 'garbage'])('rejects ambiguous DSML parameters: %s', body => {
    const raw = '<｜DSML｜tool_calls><｜DSML｜invoke name="script__run">' + body + '</｜DSML｜invoke></｜DSML｜tool_calls>';
    expect(calls(runThrough([raw]))).toMatchObject([{notExecuted:true}]);
  });

  test.each(['{"server":"script","tool":"run","args":{"timeout":1e999}}',
    '{"server":"script","tool":"run","args":{"source":"a","code":"b"}}',
    '{"server":"script","tool":"run","args":{"data":'+'['.repeat(5000)+'0'+']'.repeat(5000)+'}}'])('rejects non-round-trippable or conflicting arguments %#', raw => {
    expect(calls(runThrough([raw]))).toMatchObject([{notExecuted:true}]);
  });

  test('never rescues a nested call out of a malformed or oversize envelope', () => {
    for (const text of ['<tool_call>' + xml + '</tool_call>', '<tool_call>' + 'x'.repeat(1024 * 1024) + xml + '</tool_call>']) {
      const events = runThrough([text]);
      expect(calls(events)).toHaveLength(1);
      expect(calls(events)[0].notExecuted).toBe(true);
      expect(visible(events)).toBe('');
    }
  });

  test('rejects incomplete syntax and invalid argument JSON, not an empty-argument action', () => {
    for (const text of [xml.slice(0,-2), xml.replace('{"query":"时钟"}', '{bad'), '<tool_call>{"server":"script","tool":"run",</tool_call>']) {
      expect(calls(runThrough([text]))).toMatchObject([{ notExecuted: true }]);
    }
  });

  test('does not swallow a trailing prefix or merge separate calls with similar source', () => {
    const events = runThrough([...('ok' + xml + xml.replace('时钟', 'other') + ' <to')]);
    expect(visible(events)).toBe('ok <to');
    expect(calls(events)).toHaveLength(2);
  });

  test('bracketed calling form: one call, no markup in the answer', () => {
    const events = runThrough([
      '我先查一下。\n',
      '[[calling knowledge__search with query: 卡布奇诺 温度要求]]',
    ]);

    expect(visible(events)).toBe('我先查一下。\n');
    expect(calls(events)).toHaveLength(1);
    expect(calls(events)[0].parsed).toMatchObject({
      serverName: 'knowledge',
      toolName: 'search',
      arguments: JSON.stringify({ query: '卡布奇诺 温度要求' }),
    });
  });

  test('a bracketed sentence that is not a call stays in the answer', () => {
    const text = '这里只是说明 [[note: 温度以 92 度为准]]，不是工具调用。';
    const events = runThrough([text]);

    expect(visible(events)).toBe(text);
    expect(calls(events)).toHaveLength(0);
  });

  test('Gemma tool_call opener: one call, no markup in the answer', () => {
    const events = runThrough([
      '先列出可用文档。',
      '<|tool_call>call:knowledge__list{}<tool_call|>',
    ]);

    expect(visible(events)).toBe('先列出可用文档。');
    expect(calls(events)).toHaveLength(1);
    expect(calls(events)[0].parsed).toMatchObject({
      serverName: 'knowledge',
      toolName: 'list',
      arguments: '{}',
    });
  });

  test('DeepSeek DSML invoke: one call with its parameter, no markup in the answer', () => {
    const events = runThrough([
      '我来查询知识库。\n',
      '<｜DSML｜tool_calls>\n<｜DSML｜invoke name="knowledge__search">\n<｜DSML｜parameter name="query" string="true">卡布奇诺 温度</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>',
    ]);

    expect(visible(events)).toBe('我来查询知识库。\n');
    expect(calls(events)).toHaveLength(1);
    expect(calls(events)[0].parsed).toMatchObject({
      serverName: 'knowledge',
      toolName: 'search',
      arguments: JSON.stringify({ query: '卡布奇诺 温度' }),
    });
  });
});
