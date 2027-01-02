import type { Message } from '@/lib/llm/types';
import type { ToolCallRequest } from '@/lib/llm/types/tool-schema';

const NOTICE =
  'Earlier images are not available in this request. Only the text of earlier messages is included. If visual evidence is essential, ask the user to attach the image again.';

/**
 * Project history for a text-only recovery request after the runner has
 * excluded current-turn images. Only canonical text and well-formed
 * assistant/tool pairing survive; image payloads, URLs, `raw` and
 * `providerData` never do. Returns null when safety cannot be proved
 * (embedded media, opaque tool metadata, broken pairing, unknown shape),
 * so the caller falls back instead of replaying unsafe history.
 * Never mutates the input.
 */
export function projectRecoveryHistory(messages: Message[]): Message[] | null {
  if (!Array.isArray(messages)) return null;

  const references = new Set<string>();
  const projected: Message[] = [];
  const pending = new Map<string, string>(); // tool_call_id -> function name
  let omittedImage = false;

  for (const message of messages) {
    if (!message || typeof message !== 'object') return null;
    if (message.raw !== undefined || message.providerData !== undefined) {
      return null;
    }
    if (typeof message.content !== 'string') return null;
    if (
      !['user', 'assistant', 'system', 'developer', 'tool'].includes(
        message.role,
      )
    ) {
      return null;
    }
    if (message.images !== undefined) {
      if (!Array.isArray(message.images)) return null;
      for (const image of message.images) {
        if (typeof image !== 'string' || !image) return null;
        references.add(image);
        omittedImage = true;
      }
    }
    if (hasEmbeddedMedia(message.content)) return null;

    const base: Message = {
      role: message.role,
      content: message.content,
      ...(typeof message.id === 'string' ? { id: message.id } : {}),
    };

    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || !message.tool_call_id) {
        return null;
      }
      const expectedName = pending.get(message.tool_call_id);
      if (expectedName === undefined) return null;
      pending.delete(message.tool_call_id);
      if (message.name !== undefined) {
        if (typeof message.name !== 'string' || message.name !== expectedName) {
          return null;
        }
        base.name = message.name;
      }
      base.tool_call_id = message.tool_call_id;
      projected.push(base);
      continue;
    }

    // Any non-tool message must not strand an unanswered tool call.
    if (pending.size > 0) return null;

    if (message.role === 'assistant') {
      if (message.tool_calls !== undefined) {
        if (
          !Array.isArray(message.tool_calls) ||
          message.tool_calls.length === 0
        ) {
          return null;
        }
        const calls: ToolCallRequest[] = [];
        for (const call of message.tool_calls) {
          const clean = sanitizeToolCall(call);
          if (!clean) return null;
          if (pending.has(clean.id)) return null;
          pending.set(clean.id, clean.function.name);
          calls.push(clean);
        }
        base.tool_calls = calls;
      }
    } else if (message.tool_calls !== undefined) {
      return null;
    }
    projected.push(base);
  }

  if (pending.size > 0) return null;

  if (!omittedImage) return projected;
  // The same reference can also appear in captions, summaries or tool results.
  const wire = JSON.stringify(projected);
  for (const image of references) {
    if (wire.includes(JSON.stringify(image).slice(1, -1))) return null;
  }

  const first = projected[0];
  if (first?.role === 'system') {
    projected[0] = { ...first, content: `${NOTICE}\n\n${first.content}` };
  } else {
    projected.unshift({ role: 'system', content: NOTICE });
  }
  return projected;
}

function sanitizeToolCall(call: unknown): ToolCallRequest | null {
  if (!call || typeof call !== 'object') return null;
  const keys = Object.keys(call);
  if (
    keys.some(
      (key) => !['id', 'type', 'function', 'providerData'].includes(key),
    )
  ) {
    return null;
  }
  const record = call as Record<string, unknown>;
  if (record.providerData !== undefined) return null;
  if (
    typeof record.id !== 'string' ||
    !record.id ||
    record.type !== 'function' ||
    !record.function ||
    typeof record.function !== 'object'
  ) {
    return null;
  }
  const fn = record.function as Record<string, unknown>;
  if (Object.keys(fn).some((key) => key !== 'name' && key !== 'arguments')) {
    return null;
  }
  if (
    typeof fn.name !== 'string' ||
    !fn.name ||
    typeof fn.arguments !== 'string' ||
    hasEmbeddedMedia(fn.arguments)
  ) {
    return null;
  }
  return {
    id: record.id,
    type: 'function',
    function: { name: fn.name, arguments: fn.arguments },
  };
}

/** Data URIs and image embeds carry media bytes inside otherwise-text content. */
function hasEmbeddedMedia(content: string): boolean {
  return (
    /data:[a-z0-9.+-]+\//i.test(content) ||
    /!\[[^\]]*\]\(/i.test(content) ||
    /<img\b/i.test(content) ||
    /\b(?:image_url|input_image|inline_data|file_data)\b/i.test(content) ||
    /https?:\/\/[^\s"<>]+\.(?:jpe?g|png|gif|webp|avif|heic)\b/i.test(content)
  );
}
