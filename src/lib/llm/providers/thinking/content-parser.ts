/**
 * Shared bounded scanner for inline thinking tags in `content` deltas.
 *
 * Replaces per-strategy `tagBuffer` accumulation: answer text is emitted as
 * soon as it is known not to be part of a tag, and only a suffix that could
 * still grow into an opening or closing tag is held back (fewer than the
 * longest tag length). A held suffix that never completes is literal text,
 * released by `flush()` at stream end.
 */

export interface InlineTagPair {
  open: string;
  close: string;
}

export interface InlineSegment {
  kind: 'content' | 'thinking';
  text: string;
}

export class InlineThinkingScanner {
  private readonly pairs: readonly InlineTagPair[];
  /** Close tag for the currently open thinking region, or null in content. */
  private activeClose: string | null = null;
  /** Only a possible tag suffix: never a full tag, never accumulated prose. */
  private held = '';

  constructor(pairs: readonly InlineTagPair[]) {
    this.pairs = pairs;
  }

  /** Split `chunk` into ordered content/thinking segments, holding any tag suffix. */
  feed(chunk: string): InlineSegment[] {
    let rest = this.held + chunk;
    this.held = '';
    const segments: InlineSegment[] = [];
    const push = (kind: InlineSegment['kind'], text: string): void => {
      if (!text) return;
      const last = segments[segments.length - 1];
      if (last?.kind === kind) last.text += text;
      else segments.push({ kind, text });
    };

    while (rest.length > 0) {
      if (this.activeClose === null) {
        let openAt = -1;
        let pair: InlineTagPair | undefined;
        for (const candidate of this.pairs) {
          const index = rest.indexOf(candidate.open);
          if (index !== -1 && (openAt === -1 || index < openAt)) {
            openAt = index;
            pair = candidate;
          }
        }
        if (!pair) {
          const keep = this.partialSuffixLength(
            rest,
            this.pairs.map((p) => p.open),
          );
          push('content', keep > 0 ? rest.slice(0, -keep) : rest);
          this.held = keep > 0 ? rest.slice(-keep) : '';
          break;
        }
        push('content', rest.slice(0, openAt));
        this.activeClose = pair.close;
        rest = rest.slice(openAt + pair.open.length);
      } else {
        const close = this.activeClose;
        const closeAt = rest.indexOf(close);
        if (closeAt === -1) {
          const keep = this.partialSuffixLength(rest, [close]);
          push('thinking', keep > 0 ? rest.slice(0, -keep) : rest);
          this.held = keep > 0 ? rest.slice(-keep) : '';
          break;
        }
        push('thinking', rest.slice(0, closeAt));
        this.activeClose = null;
        rest = rest.slice(closeAt + close.length);
      }
    }
    return segments;
  }

  /** Release a held partial-tag suffix literally at stream end; idempotent. */
  flush(): InlineSegment[] {
    if (!this.held) return [];
    const segment: InlineSegment = {
      kind: this.activeClose === null ? 'content' : 'thinking',
      text: this.held,
    };
    this.held = '';
    this.activeClose = null;
    return [segment];
  }

  reset(): void {
    this.held = '';
    this.activeClose = null;
  }

  /** Length of the longest proper prefix of any tag that `text` ends with. */
  private partialSuffixLength(text: string, tags: readonly string[]): number {
    let keep = 0;
    for (const tag of tags) {
      for (
        let length = Math.min(text.length, tag.length - 1);
        length > keep;
        length -= 1
      ) {
        if (text.endsWith(tag.slice(0, length))) {
          keep = length;
          break;
        }
      }
    }
    return keep;
  }
}
