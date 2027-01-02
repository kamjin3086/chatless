import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildAgentContractBlock } from '@/lib/mcp/prompt/agentContract';
import { MCPPrompts, RAGPrompts, DocumentPrompts, ConversationPrompts } from '@/lib/prompts/SystemPrompts';
import { DEFAULT_RAG_TEMPLATES } from '@/lib/rag/PromptTemplate';
import { buildTimeContextMessage, buildSimpleTimeContext } from '@/lib/prompts/TimeContext';
import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';
import { platformContext } from '@/lib/mcp/prompt/platformContext';
import { MCP_FILESYSTEM_TOOLS } from '@/lib/mcp/nativeTools/mcpFilesystem';
import { SHELL_EXECUTOR_TOOLS } from '@/lib/mcp/nativeTools/shellExecutor';
import { WEB_SEARCH_TOOLS } from '@/lib/mcp/nativeTools/webSearch';
import { KNOWLEDGE_TOOLS } from '@/lib/mcp/nativeTools/knowledge';
import { SKILL_UNIFIED_TOOLS } from '@/lib/mcp/nativeTools/skillUnifiedTools';
import { buildSkillIndex } from '@/lib/skills/skillIndex';
import { SYSTEM_PROMPT_TOOLS } from '@/lib/mcp/nativeTools/systemPrompts';

/**
 * Prompts are English-only on purpose: English instructions behaved noticeably
 * more consistently across providers and models. Section labels use ASCII
 * brackets (`[Tool result]`), not the CJK brackets they used to carry. The
 * answer language is a separate instruction ("answer in the language the user
 * wrote in"), so this guard says nothing about what the user reads.
 *
 * See docs/prompt-language.md. UI strings, user-facing errors, log lines and
 * intent-detection keyword lists are deliberately not covered.
 */
const CJK = /[\u4e00-\u9fff]/;
/** CJK brackets were the old section delimiters; prompts use ASCII brackets now. */
const CJK_BRACKETS = /[\u3010\u3011]/;

/** Loaded at runtime into tool descriptions, so they are prompts too. */
const LOADED_TOOL_DOCS = ['fs.txt', 'shell_run.txt', 'web.txt', 'tools.txt', 'skills.txt', 'web_search.txt'];

function findForbidden(value: unknown, path = '$', out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (CJK.test(value)) out.push(`CJK in ${path}: ${value.slice(0, 80)}`);
    else if (CJK_BRACKETS.test(value)) out.push(`CJK brackets in ${path}: ${value.slice(0, 80)}`);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => findForbidden(entry, `${path}[${index}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) findForbidden(entry, `${path}.${key}`, out);
  }
  return out;
}

function expectAllEnglish(label: string, value: unknown) {
  expect(findForbidden(value), label).toEqual([]);
}

describe('prompt language', () => {
  it('keeps the agent contract English', () => {
    expectAllEnglish('agent contract', buildAgentContractBlock().content);
  });

  it('keeps the built-in prompt templates English', () => {
    expectAllEnglish('MCPPrompts', MCPPrompts);
    expectAllEnglish('RAGPrompts', RAGPrompts);
    expectAllEnglish('DocumentPrompts', DocumentPrompts);
    expectAllEnglish('ConversationPrompts', ConversationPrompts);
    expectAllEnglish('DEFAULT_RAG_TEMPLATES', DEFAULT_RAG_TEMPLATES);
  });

  it('keeps time and platform context English', () => {
    expectAllEnglish('time context', [buildTimeContextMessage(false), buildTimeContextMessage(true), buildSimpleTimeContext()]);

    const platforms: RuntimePlatform[] = ['windows', 'macos', 'linux', 'android', 'unknown'];
    for (const platform of platforms) {
      expectAllEnglish(`shell guidance (${platform})`, platformContext(platform));
    }
  });

  it('keeps the skill index English', () => {
    // Built at runtime from the installed skills, but it is still prompt text - and it has
    // three rungs, each with its own wording, so each one gets the gate.
    const full = buildSkillIndex([
      { id: 'pdf-forms', name: 'PDF forms', description: 'Fill PDF forms. Use when a PDF needs filling.' },
      { id: 'deploy', name: 'Deploy', description: 'Deploy the app.', invocation: 'user-only' },
    ]);
    expectAllEnglish('skill index', [full.availabilityLine, full.indexText]);
    expect(full.availabilityLine, 'the sample should exercise both texts').toBeTruthy();

    const withLongDescriptions = Array.from({ length: 40 }, (_, i) => ({
      id: `skill-${i}`,
      name: `Skill ${i}`,
      description: `Does thing ${i}. `.repeat(20),
    }));
    const names = buildSkillIndex(withLongDescriptions);
    expect(names.rung, 'sample must land on the names rung').toBe('names');
    expectAllEnglish('skill index (names rung)', [names.availabilityLine, names.indexText]);

    const withLongNames = Array.from({ length: 40 }, (_, i) => ({
      id: `skill-${i}`,
      name: `very-long-skill-name-number-${i}`,
      description: `Does thing ${i}. `.repeat(20),
    }));
    const none = buildSkillIndex(withLongNames);
    expect(none.rung, 'sample must land on the no-list rung').toBe('none');
    expectAllEnglish('skill index (no-list rung)', [none.availabilityLine]);
  });

  it('keeps every native tool description English', () => {
    const tools = [
      ...MCP_FILESYSTEM_TOOLS,
      ...SHELL_EXECUTOR_TOOLS,
      ...WEB_SEARCH_TOOLS,
      ...KNOWLEDGE_TOOLS,
      ...SKILL_UNIFIED_TOOLS,
      ...SYSTEM_PROMPT_TOOLS,
    ];
    for (const tool of tools) {
      expectAllEnglish(`tool ${tool.name}.description`, tool.description);
      const schema = (tool.input_schema as { schema?: unknown } | undefined)?.schema;
      // Without this a renamed or dropped schema would make the check vacuously pass.
      expect(schema, `tool ${tool.name}.parameters is missing`).toBeDefined();
      expectAllEnglish(`tool ${tool.name}.parameters`, schema);
    }

  });

  it('keeps the prompts built at a call site English', () => {
    // The continuation turn is assembled in the send path, not in SystemPrompts,
    // so a Chinese string there would slip past every prompt object above.
    const source = readFileSync(
      join(process.cwd(), 'src/hooks/useChatActions.ts'),
      'utf8',
    );
    const argument = /continuationPrompt:([\s\S]*?)\n {10}\S/.exec(source)?.[1];
    expect(argument, 'continuationPrompt is missing from the send path').toBeDefined();
    expect(argument).toContain('ConversationPrompts.continueStoppedRun');
    expectAllEnglish('continuationPrompt argument', argument);

    expect(ConversationPrompts.continueStoppedRun.trim().length).toBeGreaterThan(0);
  });

  it('keeps the tool documentation that is appended to descriptions English', () => {
    expect(LOADED_TOOL_DOCS.length).toBeGreaterThan(0);
    for (const name of LOADED_TOOL_DOCS) {
      const text = readFileSync(join(process.cwd(), 'public', 'tool-docs', name), 'utf8');
      expectAllEnglish(name, text);
    }

    // Nothing else belongs under tool-docs: a new document must be a deliberate
    // decision about whether it is loaded (and therefore English) or unused.
    const entries = readdirSync(join(process.cwd(), 'public', 'tool-docs'));
    expect(entries.sort()).toEqual([...LOADED_TOOL_DOCS].sort());
  });
});
