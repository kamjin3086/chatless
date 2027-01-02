/**
 * Sanitized replay of the 2027-01-01 clock incident: a model answered a
 * text-only question with a textual `script__run` envelope for
 * `clock.now()`, streamed as OpenAI-compatible SSE deltas. No captured
 * payload, user content, or photo is checked in - the reasoning is a
 * generated placeholder and the body is the exact ASCII envelope the plan
 * pins. Frame boundaries reproduce the observed incident: a first
 * assistant-role delta with empty content, the recorded reasoning and
 * content chunk lengths, an empty `stop` delta, then `[DONE]`.
 */

export const CLOCK_BODY =
  '<tool_call>\n<function=script__run>\n<parameter=source>\nclock.now()\n</parameter>\n</function>\n</tool_call>';

export const CLOCK_REASONING =
  'clock check clock check clock check clock check';

export const CLOCK_REASONING_CHUNK_LENGTHS = [4, 5, 8, 5, 1, 4, 7, 6, 4, 3];

export const CLOCK_CONTENT_CHUNK_LENGTHS = [
  11, 1, 1, 8, 1, 6, 2, 3, 1, 1, 1, 9, 1, 6, 1, 1, 5, 4, 2, 1, 2, 9, 1, 1, 2, 8,
  1, 1, 12,
];

const delta = (value: unknown, finish_reason: string | null = null) =>
  JSON.stringify({ choices: [{ delta: value, finish_reason }] });

function chunkBy(text: string, lengths: readonly number[]): string[] {
  const chunks: string[] = [];
  let offset = 0;
  for (const length of lengths) {
    chunks.push(text.slice(offset, offset + length));
    offset += length;
  }
  if (offset !== text.length) {
    throw new Error(`chunk lengths sum to ${offset}, expected ${text.length}`);
  }
  return chunks;
}

function finishFrames(): string[] {
  return [delta({}, 'stop'), '[DONE]'];
}

function reasoningFrames(): string[] {
  return chunkBy(CLOCK_REASONING, CLOCK_REASONING_CHUNK_LENGTHS).map((piece) =>
    delta({ reasoning_content: piece }),
  );
}

/**
 * The incident stream as JSON frame strings (plus the `[DONE]` sentinel),
 * ready to wrap in `data: ...` SSE lines.
 */
export function clockFrames(): string[] {
  return [
    delta({ role: 'assistant', content: '' }),
    ...reasoningFrames(),
    ...chunkBy(CLOCK_BODY, CLOCK_CONTENT_CHUNK_LENGTHS).map((piece) =>
      delta({ content: piece }),
    ),
    ...finishFrames(),
  ];
}

/** Same stream, with the body delivered as a single content delta. */
export function clockFramesSingleFrame(): string[] {
  return [
    delta({ role: 'assistant', content: '' }),
    ...reasoningFrames(),
    delta({ content: CLOCK_BODY }),
    ...finishFrames(),
  ];
}

/** Same stream, with the body split into exactly two content deltas. */
export function clockFramesWithContentSplit(split: number): string[] {
  if (split < 0 || split > CLOCK_BODY.length) {
    throw new Error(`split ${split} outside 0..${CLOCK_BODY.length}`);
  }
  return [
    delta({ role: 'assistant', content: '' }),
    ...reasoningFrames(),
    delta({ content: CLOCK_BODY.slice(0, split) }),
    delta({ content: CLOCK_BODY.slice(split) }),
    ...finishFrames(),
  ];
}

/** Same stream, with the body delivered one character per content delta. */
export function clockFramesOneCharContent(): string[] {
  return [
    delta({ role: 'assistant', content: '' }),
    ...reasoningFrames(),
    ...[...CLOCK_BODY].map((piece) => delta({ content: piece })),
    ...finishFrames(),
  ];
}
