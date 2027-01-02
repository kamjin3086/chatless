import type { Message } from './types';
import type { toolRoute } from './toolRoute';

type Route = Awaited<ReturnType<typeof toolRoute>>;
export type ProbeResult =
  | 'verified'
  | 'partial'
  | 'unsupported'
  | 'inconclusive';
const name = 'chatless_capability_probe';
const tools = [
  {
    name,
    description:
      'Return the synthetic receipt for an integer. No side effects.',
    parameters: {
      type: 'object',
      required: ['value'],
      properties: { value: { type: 'integer' } },
    },
  },
];

export type ProbeEvidence = 'verified' | 'unsupported' | 'unverified';
// Only decisive outcomes are local evidence. Never retain an adapter or its API key.
const evidence = new Map<
  string,
  {
    destination: Pick<Route, 'sameDestination'>;
    model: string;
    result: ProbeEvidence;
    expires: number;
  }
>();
export function forgetProbe(provider: string) {
  evidence.delete(provider);
}
export function probeEvidence(provider: string, route: Route): ProbeEvidence {
  const record = evidence.get(provider);
  if (
    !record ||
    record.expires <= Date.now() ||
    route.adapter !== 'openai-compatible' ||
    record.model !== route.wireModel ||
    !route.matches(record.destination)
  )
    return 'unverified';
  return record.result;
}

/** The only tool is synthetic. Never pass probe events to a chat coordinator. */
export async function probeNativeTools(
  provider: string,
  model: string,
  route: Route,
  signal: AbortSignal,
): Promise<ProbeResult> {
  if (route.adapter !== 'openai-compatible' || signal.aborted)
    return 'inconclusive';
  const { streamChat, cancelStream } = await import('@/lib/llm');
  const remember = (result: 'verified' | 'unsupported') => {
    if (controller.signal.aborted) return 'inconclusive';
    evidence.set(provider, {
      destination: { sameDestination: route.sameDestination },
      model: route.wireModel,
      result,
      expires: Date.now() + 3600000,
    });
    return result;
  };
  const messages: Message[] = [
    {
      role: 'user',
      content: `Call ${name} exactly once with value 37. Once you receive the tool result, answer with only its receipt string.`,
    },
  ];
  const requestId = `probe-${crypto.randomUUID()}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 60000);
  const cancel = () => cancelStream(requestId);
  controller.signal.addEventListener('abort', cancel, { once: true });
  async function turn() {
    if (signal.aborted || controller.signal.aborted)
      throw new Error('Cancelled');
    let text = '',
      finish = '',
      wire = false;
    const calls: { id: string; fn: string; args: string }[] = [];
    let failure: Error | undefined;
    const stopped = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new Error('Probe cancelled')),
        { once: true },
      );
    });
    await Promise.race([
      stopped,
      streamChat(
        provider,
        model,
        messages,
        {
          assertToolRoute: route.assertRoute,
          onToolWire(count, choice) {
            if (count !== 1 || choice !== 'auto')
              throw new Error('Unexpected probe protocol');
            wire = true;
          },
          onProbeCall(id, fn, args) {
            calls.push({ id, fn, args });
          },
          onEvent(event) {
            if (event.type === 'content_token') text += event.content;
          },
          onFinishReason(reason) {
            finish = reason;
          },
          onError(error) {
            failure = error;
          },
        },
        {
          tools,
          toolChoice: 'auto',
          maxTokens: 700,
          __requestId: requestId,
          __signal: controller.signal,
        },
      ),
    ]);
    if (failure) throw failure;
    if (!wire || controller.signal.aborted) throw new Error('Incomplete probe');
    return { calls, text: text.trim(), finish };
  }
  try {
    const first = await turn();
    const [call] = first.calls;
    if (!call)
      return /<tool_call>|<use_mcp_tool>/.test(first.text)
        ? 'partial'
        : 'inconclusive';
    if (
      first.finish !== 'tool_calls' ||
      first.calls.length !== 1 ||
      first.text ||
      !call.id?.trim() ||
      call.fn !== name ||
      !/^\s*\{\s*"value"\s*:\s*37\s*\}\s*$/.test(call.args)
    )
      return 'partial';
    const receipt = crypto.randomUUID().slice(0, 8);
    messages.push(
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: call.id,
            type: 'function',
            function: { name, arguments: call.args },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify({ receipt }),
      },
    );
    const second = await turn();
    if (
      second.calls.length ||
      second.text !== receipt ||
      second.finish !== 'stop'
    )
      return 'partial';
    return remember('verified');
  } catch (error) {
    const err = error as { status?: number; message?: string };
    if (
      (err.status === 400 || err.status === 422) &&
      /\btools (?:are )?not supported\b/i.test(err.message || '')
    )
      return remember('unsupported');
    return 'inconclusive';
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', cancel);
  }
}
