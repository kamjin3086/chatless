/** Framing only: never interpret arguments or run a tool here. */
const frames = [
  ['<use_mcp_tool>', '</use_mcp_tool>'],
  ['<tool_call>', '</tool_call>'],
  ['<function=', '</function>'],
  ['[[calling', ']]'],
  ['<|tool_call>', '<tool_call|>'],
  ['<｜DSML｜tool_calls>', '</｜DSML｜tool_calls>'],
  ['<｜DSML｜function_calls>', '</｜DSML｜function_calls>'],
  ['<｜DSML｜invoke ', '</｜DSML｜invoke>'],
  ['<|channel|>commentary to=', 'json'],
  ['{"server":', 'json'],
  ['{"tool":', 'json'],
  ['{"type":"tool_call"', 'json'],
] as const;

// Four times the script source limit leaves room for JSON quoting. Limit the
// unreadable preview independently and drain through the closer on overflow.
export const MAX_CALL_CHARS = 1024 * 1024;
const PREVIEW = 512;
const markers = new Map<string, string>(frames);
markers.set('<think>', '</think>');
const prefixes = new Set<string>();
for (const open of markers.keys()) {
  for (let i = 1; i < open.length; i++) prefixes.add(open.slice(0, i));
}

export type Span = { kind: 'text' | 'call' | 'unreadable'; text: string };

class Frame {
  private tail = '';
  private depth = 0;
  private quoted = false;
  private escaped = false;
  private overflow = false;
  private jsonBody = false;
  private awaitingBody = true;
  interrupted = false;

  constructor(
    private text: string,
    private readonly close: string,
  ) {
    if (text.startsWith('{')) this.depth = 1;
  }

  push(c: string): boolean {
    if (!this.overflow) {
      this.text += c;
      if (this.text.length > MAX_CALL_CHARS) {
        this.text = this.text.slice(0, PREVIEW);
        this.overflow = true;
      }
    }
    if (this.close !== 'json' && !this.jsonBody) {
      // A JSON string can contain a literal closing tag. Only enable JSON
      // quoting inside object arguments, never for unescaped Qwen source.
      const startsObject =
        c === '{' &&
        (this.close === '</use_mcp_tool>' ||
          (this.close === '</tool_call>' && this.awaitingBody));
      if (!/\s/.test(c)) this.awaitingBody = false;
      if (startsObject) {
        this.jsonBody = true;
      } else {
        this.tail = (this.tail + c).slice(-this.close.length);
        return this.tail === this.close;
      }
    }
    if (this.quoted) {
      if (this.escaped) this.escaped = false;
      else if (c === '\\') this.escaped = true;
      else if (c === '"') this.quoted = false;
    } else if (c === '"') this.quoted = true;
    else if (c === '{') this.depth++;
    else if (c === '}' && this.depth > 0 && --this.depth === 0) {
      this.jsonBody = false;
      return this.close === 'json';
    }
    if (this.jsonBody && !this.quoted) {
      this.tail = (this.tail + c).slice(-this.close.length);
      return this.tail === this.close;
    }
    return false;
  }

  finish(complete: boolean): Span {
    return complete && !this.overflow && !this.interrupted
      ? { kind: 'call', text: this.text }
      : { kind: 'unreadable', text: this.text.slice(0, PREVIEW) };
  }
}

/** Per response. Never retain the whole answer or re-scan it for executable substrings. */
export class ToolSpans {
  private pending = '';
  private frame?: Frame;
  private literalEnd = '';
  private literalTail = '';
  private lineStart = true;
  private preceding = '';
  private delimiter = '';
  private runLength = 0;
  private codeWidth = 0;

  push(chunk: string): Span[] {
    const spans: Span[] = [];
    let prose = '';
    const flush = () => {
      if (prose) spans.push({ kind: 'text', text: prose });
      prose = '';
    };
    for (const c of chunk) {
      if (this.frame) {
        if (this.frame.push(c)) {
          spans.push(this.frame.finish(true));
          this.frame = undefined;
          this.preceding = '';
          this.lineStart = false;
        }
        continue;
      }
      // Delay deciding a Markdown delimiter's width until the run ends.
      if (this.runLength && c !== this.delimiter) {
        if (!this.codeWidth) {
          if (this.delimiter === '`' || this.runLength >= 2)
            this.codeWidth = this.runLength;
        } else if (this.runLength >= this.codeWidth) this.codeWidth = 0;
        this.runLength = 0;
      }
      this.pending += c;
      while (this.pending) {
        if (!this.literalEnd && !this.codeWidth) {
          if (prefixes.has(this.pending)) break;
          const close = markers.get(this.pending);
          if (close && this.pending !== '<think>') {
            flush();
            this.frame = new Frame(this.pending, close);
            this.pending = '';
            break;
          }
          if (close) this.literalEnd = close;
        }
        const ch = this.pending[0];
        this.pending = this.pending.slice(1);
        prose += ch;
        this.noteLiteral(ch);
      }
    }
    flush();
    return spans;
  }

  private noteLiteral(c: string) {
    if (this.literalEnd) {
      this.literalTail = (this.literalTail + c).slice(-this.literalEnd.length);
      if (
        this.literalTail === this.literalEnd ||
        (c === '\n' && this.literalEnd !== '</think>')
      ) {
        this.literalEnd = this.literalTail = '';
      }
    } else if (
      (c === '`' || c === '~') &&
      (!this.codeWidth || this.delimiter === c)
    ) {
      this.delimiter = c;
      this.runLength++;
    } else if (!this.codeWidth) {
      if (this.lineStart && c === '>') this.literalEnd = '\n';
      else if (c === '“') this.literalEnd = '”';
      else if (c === '‘') this.literalEnd = '’';
      else if (c === '"' || (c === "'" && !/\w/.test(this.preceding)))
        this.literalEnd = c;
    }
    if (c === '\n') this.lineStart = true;
    else if (!/\s/.test(c)) this.lineStart = false;
    this.preceding = c;
  }

  interrupt(): Span[] {
    // Never stitch together a call or an opener across another channel.
    if (this.frame) this.frame.interrupted = true;
    const text = this.pending;
    this.pending = '';
    return text ? [{ kind: 'text', text }] : [];
  }

  finish(): Span[] {
    if (this.frame) return [this.frame.finish(false)];
    return this.pending ? [{ kind: 'text', text: this.pending }] : [];
  }
}
