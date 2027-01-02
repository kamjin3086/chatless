"use client";

import React, { useRef, useState, useEffect, useLayoutEffect, useMemo, useCallback } from "react";
import {
  commitHistory,
  composerHistory,
  historyShortcut,
  redoHistory,
  undoHistory,
} from "./composerHistory";
import { composerFloor, composerMaxHeight, composerNeedsScrollbar, nextInputHeight } from "./inputHeight";
import { Bookmark, FolderOpen, ListChecks, Paperclip, Send, StopCircle } from "lucide-react";
import { KnowledgeService, KnowledgeBase } from '@/lib/knowledgeService';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/sonner';
// 输入框上方“长条附加项”已移除：保留输入框下方彩色标签条即可
import { McpMentionPanel } from './input/McpMentionPanel';
import { SkillMentionPanel } from './input/SkillMentionPanel';
import { AttachmentMenu } from './input/AttachmentMenu';
import { documentAttachmentErrorDescription, documentAttachmentSizeLimit } from './input/documentAttachmentErrors';
import { AndroidDocumentAttachmentStatus, useAndroidDocumentAttachment } from './input/AndroidDocumentAttachment';
import { useAndroidChatNavigation } from './androidChatNavigation';
import { AndroidPhotoPreview } from './input/AndroidPhotoPreview';
import { useAndroidPhotoDraft } from './input/useAndroidPhotoDraft';
import { createAttachmentHandoff, sendFileDraft, type FileDraft, type FileHandoff, type AttachmentCallbacks } from '@/lib/chat/attachmentHandoff';
import { useConversationDraft } from './useConversationDraft';
import { useStreamStartDraftClear } from './useStreamStartDraftClear';
import { AndroidAttachmentChips } from './input/AndroidAttachmentChips';
import { useAndroidAttachmentSelections } from './input/androidAttachmentSelection';
import { type AndroidPhotoSendCallbacks, type AndroidPhotoSendOptions } from '@/lib/android/androidPhotoSend';
import type { AndroidPhotoDraftHandoff } from '@/lib/android/androidPhotoDraftHandoff';
import { findComposerQuery, insertComposerTrigger, replaceComposerQuery, type ComposerTrigger } from './input/composerTriggers';
import { useConversationAttachmentStore } from '@/store/conversationAttachmentStore';
import { translate } from '@/i18n';
import { useTranslation } from '@/i18n/useTranslation';
import { useLocaleStore } from '@/store/localeStore';
import { ActiveCapabilitiesBar } from './input/ActiveCapabilitiesBar';
import { WebSearchToggle } from './input/WebSearchToggle';
import { McpQuickToggle } from './input/McpQuickToggle';
import { ContextCompressionButton } from './input/ContextCompressionButton';
import type { Skill } from '@/lib/skills/types';
import { getSkillManager } from '@/lib/skills';
import { takeSkillCommands } from './skillsSlash';
import type { ModelParameters } from '@/types/model-params';
import { createSafePreview } from '@/lib/utils/tokenBudget';
import { getCurrentKnowledgeBaseConfig } from '@/lib/knowledgeBaseConfig';
import { SlashPromptPanel } from './SlashPromptPanel';
import { usePromptStore } from '@/store/promptStore';
import { useChatStore } from '@/store/chatStore';
import { afterStartupPaint, startupMonitor } from '@/lib/utils/startupPerformanceMonitor';
import { renderPromptContent } from '@/lib/prompt/render';
import { mcpPreheater } from '@/lib/mcp/mcpPreheater';
import { useUiSession } from '@/store/uiSession';
import { useRouter, useSearchParams } from 'next/navigation';
import { useKnowledgeBaseSelection } from '@/hooks/useKnowledgeBaseSelection';
import { detectTauriEnvironment } from "@/lib/utils/environment";
import { getProcessSandbox } from "@/lib/skills/sandbox";
import {
  hasInlineReferences,
  renderInlineReferencesForOverlay,
} from './input/inlineReferenceHighlight';
import {
} from "@/lib/mcp/chatIntegration";
import { isImeComposition, useImeCompositionTarget } from "@/lib/ime";

const MAX_DOCUMENT_ATTACHMENT_BYTES = 20 * 1024 * 1024; // Matches the native parser limit.

/**
 * The composer's height has to be right before the browser paints. A passive effect runs
 * after paint, so every keystroke that changes the box showed one frame at the old height
 * (with its own scrollbar state) before the corrected one - which reads as the composer
 * twitching while typing. `useLayoutEffect` measures and writes before paint; the alias keeps
 * the server render off the `useLayoutEffect does nothing on the server` path.
 */
const useLayoutEffectOnClient = typeof window === "undefined" ? useEffect : useLayoutEffect;

// One line box for native editing and the paint-only mirror. In particular, do
// not freeze a computed font size across the sm breakpoint or an orientation change.
// Bottom padding is not part of the shared layout: Android controls are 44px
// (globals.css touch-target floor) and sit at bottom-1, so they reach 48px up;
// the desktop 36px `pb-9` would put a second line's text bottom inside them.
// `pb-12` (48px) on Android only, applied identically to textarea and mirror.
const composerTextLayout = 'pl-8 sm:pl-10 pr-28 sm:pr-24 pt-2.5 text-sm sm:text-base tabular-nums whitespace-pre-wrap [overflow-wrap:break-word] [font-variant-ligatures:none] [font-kerning:none]';

interface EditingMessageData {
  content: string;
  documentReference?: {
    fileName: string;
    fileType: string;
    fileSize: number;
    summary: string;
  };
  contextData?: string;
  knowledgeBaseReference?: {
    id: string;
    name: string;
  };
}

interface ChatInputProps {
  onSendMessage: (
    content: string,
    documentData?: {
      documentReference: {
        fileName: string;
        fileType: string;
        fileSize: number;
        summary: string;
      };
      contextData: string;
      sourceContent?: string;
      sourceBytes?: Uint8Array;
    },
    knowledgeBase?: {
      id: string;
      name: string;
    },
    options?: Partial<AndroidPhotoSendOptions> & AndroidPhotoSendCallbacks & { planOnly?: boolean; explicitSkillIds?: string[] }
  ) => void | Promise<void>;
  androidPhotoHandoff?: AndroidPhotoDraftHandoff;
  fileHandoff?: FileHandoff;
  onImageUpload?: (file: File) => void;
  onFileUpload?: (file: File) => void;
  isLoading?: boolean;
  tokenCount?: number;
  disabled?: boolean;
  onStopGeneration?: () => void;
  isStoppingGeneration?: boolean;
  onBeforeSendMessage?: () => Promise<boolean>;
  selectedKnowledgeBaseId?: string; // 来自URL参数或父组件的知识库ID
  editingMessage?: EditingMessageData | null;
  onCancelEdit?: () => void;
  // 会话参数相关
  providerName?: string;
  modelId?: string;
  modelLabel?: string;
  conversationId?: string; // 添加会话ID参数
   showStarterActions?: boolean;
  /** Text to drop into the composer when the start panel is tapped. Change `at` to re-send. */
  starterSeed?: { text: string; at: number } | null;
  onSessionParametersChange?: (parameters: ModelParameters) => void;
}

export function ChatInput({
  onSendMessage,
  onImageUpload: _onImageUpload,
  onFileUpload,
  isLoading = false,
  disabled = false,
  onStopGeneration,
  isStoppingGeneration = false,
  onBeforeSendMessage,
  selectedKnowledgeBaseId,
  tokenCount = 0,
  editingMessage = null,
  onCancelEdit,
  providerName,
  modelId,
  modelLabel: _modelLabel,
  onSessionParametersChange: _onSessionParametersChange,
  conversationId,
  showStarterActions = false,
  starterSeed,
  androidPhotoHandoff,
  fileHandoff,
}: ChatInputProps) {
  const android = Boolean(useAndroidChatNavigation());
  const androidDocument = useAndroidDocumentAttachment(android ? conversationId : undefined);
  const [composerSelection, setComposerSelection] = useState<{ text: string; caret: number } | null>(null);
  // 直接应用提示词，无需弹窗
  const inlineVarsRef = useRef<Record<string,string>>({});
  const [isParsingDocument, setIsParsingDocument] = useState(false);
  const [attachedDocument, setAttachedDocument] = useState<FileDraft['document']>(null);
  const [attachedImages, setAttachedImages] = useState<FileDraft['images']>([]);
  const [localFiles] = useState(() => createAttachmentHandoff<FileDraft>());
  const files = fileHandoff ?? localFiles;

  // 知识库选择相关状态
  const [allKnowledgeBases, setAllKnowledgeBases] = useState<KnowledgeBase[]>([]);

  // 加载知识库列表
  useEffect(() => {
    (async () => {
      try {
        await KnowledgeService.initDb();
        const kbs = await KnowledgeService.getAllKnowledgeBases();
        setAllKnowledgeBases(kbs);
      } catch {
        // ignore
      }
    })();
  }, []);

  // 知识库选项（用于上拉选择）
  const knowledgeBaseOptions = useMemo(() =>
    allKnowledgeBases.map(kb => ({ id: kb.id, label: kb.name })),
    [allKnowledgeBases]
  );

  // 会话参数设置弹窗：已迁移到右上角三点菜单统一入口（避免占用输入区空间）

  const _router = useRouter();
  const t = useTranslation();
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const searchParams = useSearchParams();
  const consumeKnowledgeBaseDeepLink = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('knowledgeBase')) return;
    params.delete('knowledgeBase');
    const query = params.toString();
    _router.replace(`${window.location.pathname}${query ? `?${query}` : ''}`, { scroll: false });
  }, [_router]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const storedConversationId = useChatStore((s) => s.currentConversationId);
  const loadingConversations = useChatStore((s) => s.isLoadingConversations);
  const hasLoadedConversations = useChatStore((s) => s.hasLoadedConversations);
  useEffect(() => {
    if (!hasLoadedConversations || disabled || isParsingDocument) return;
    return afterStartupPaint(() => {
      const input = textareaRef.current;
      if (input && !input.disabled && input.getClientRects().length > 0) {
        startupMonitor.markChatReady('composerEditable');
      }
    });
  }, [hasLoadedConversations, disabled, isParsingDocument]);
  const currentConvId = conversationId || storedConversationId;
  // The photo batch and folder of this chat: the chips above the composer show them, the
  // attachment sheet is the only place that picks or forgets them.
  const androidAttachments = useAndroidAttachmentSelections(
    android ? currentConvId ?? undefined : undefined,
  );
  const workspaceDirectory = useConversationAttachmentStore((s) => {
    if (android) return undefined;
    if (!currentConvId) return undefined;
    return s.mountedDirByConversation[currentConvId] ?? (s.workspaceExistsByConversation[currentConvId]
      ? s.sessionDirByConversation[currentConvId]
      : undefined);
  });
  const { selectedKnowledgeBase, selectKnowledgeBase, removeSelectedKnowledgeBase } = useKnowledgeBaseSelection({
    conversationId: currentConvId || null,
    deepLinkId: selectedKnowledgeBaseId,
    deepLinkConversationId: searchParams.get('conversation') || searchParams.get('conversationId') || undefined,
    consumeDeepLink: consumeKnowledgeBaseDeepLink,
    ready: !loadingConversations,
  });
  // —— 输入框高度控制：默认自适应，支持顶部拖拽，最大不超过视口 40% ——
  // The drag handle's floor until the element's own metrics are read; the composer's real
  // floor is `composerFloor(...)` - two lines - measured per element in `adjustTextareaHeight`.
  const MIN_INPUT_HEIGHT = 66;
  // The composer's own undo list; see ./composerHistory for why native undo is not enough.
  const historyRef = useRef(composerHistory(""));
  const historyScopeRef = useRef<string | null>(currentConvId ?? null);
  // The undo history is scoped to the conversation actually on screen, not
  // just the route prop: with only the prop, a conversation reached through
  // the store's current id would never reset the history, and undo could
  // carry one conversation's text into another (#214).
  const historyScope = currentConvId ?? null;
  const [maxInputHeight, setMaxInputHeight] = useState<number>(() =>
    composerMaxHeight(window.innerHeight),
  );
  const sessionManualHeight = useUiSession((s: any)=> s.chatInputHeight);
  const setSessionManualHeight = useUiSession((s: any)=> s.setChatInputHeight);
  const planOnly = useUiSession((s: any) => s.getPlanOnly(currentConvId));
  const setPlanOnly = useUiSession((s: any) => s.setPlanOnly);
  const [manualHeight, setManualHeight] = useState<number | null>(sessionManualHeight);
  const [resizing, setResizing] = useState<{ startY: number; startH: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const imagePasteGuardRef = useRef<boolean>(false);

  // 统一追加图片到附加区
  const appendImageFromBlob = async (blob: Blob, nameHint: string) => {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      setAttachedImages(prev => [...prev, { name: nameHint, dataUrl, fileSize: blob.size }]);
    } catch (error) {
      console.error('[ChatInput] Could not read image attachment:', error);
      toast.error(translate(useLocaleStore.getState().locale, 'chatAttachment.imageReadFailed').replace('{name}', () => nameHint));
    }
  };

  // 统一的“agent 是否仍在运行”信号：不要只依赖父组件 isLoading（它只覆盖 LLM stream 阶段）
  const storeAgentRunning = useChatStore((s: any) => {
    const cid = conversationId || s.currentConversationId;
    if (!cid) return false;
    const conv = (s.conversations || []).find((c: any) => c && c.id === cid);
    const lastAssistant = [...(Array.isArray(conv?.messages) ? conv.messages : [])]
      .reverse()
      .find((m: any) => m?.role === 'assistant' && m.id);
    return Boolean(lastAssistant?.id && s.agentRuns?.[lastAssistant.id]?.running);
  });
  const effectiveLoading = isLoading || storeAgentRunning;
  const clearInputDraft = useChatStore((s)=>s.clearInputDraft);
  // Per-conversation draft isolation (#214): the store is the single source
  // of truth for the box text, read during render, so a switch shows the
  // destination's own draft (or blank) on the first render. See
  // useConversationDraft.
  const { text: inputValue, setText: setInputValue } = useConversationDraft(currentConvId);

  // The mention/composer panel tracks a selection inside the current text; a
  // conversation switch loads different text, so the selection resets with it.
  useEffect(() => {
    setComposerSelection(null);
  }, [currentConvId]);

  const clearAndroidPhotoText = useCallback((id: string) => {
    setInputValue('');
    historyRef.current = composerHistory('');
    if (currentConvId === id) clearInputDraft(id);
  }, [clearInputDraft, currentConvId, setInputValue]);
  const androidPhoto = useAndroidPhotoDraft(
    currentConvId, inputValue, android ? providerName : undefined, modelId,
    android ? androidPhotoHandoff : undefined, setInputValue, clearAndroidPhotoText,
    Boolean(attachedDocument || attachedImages.length || editingMessage || isParsingDocument),
  );
  const photoConflictsWithDraft = Boolean(attachedDocument || editingMessage || isParsingDocument);
  const failedFiles = React.useSyncExternalStore(files.subscribe, () => files.read(currentConvId), () => null);
  useLayoutEffectOnClient(() => {
    if (!failedFiles || files.read(currentConvId) !== failedFiles) return;
    files.remove(failedFiles);
    if (inputValue || attachedImages.length || photoConflictsWithDraft || androidPhoto.snapshot || androidPhoto.acquiring) return;
    setAttachedDocument(failedFiles.document);
    setAttachedImages(failedFiles.images);
    setInputValue(failedFiles.text);
  }, [files, failedFiles, currentConvId, inputValue, attachedImages, photoConflictsWithDraft, androidPhoto.snapshot, androidPhoto.acquiring, setInputValue]);
  const draftRevision = useMemo(() => ({}), [currentConvId, inputValue]);
  const liveRevision = useRef(draftRevision);
  useLayoutEffectOnClient(() => { liveRevision.current = draftRevision; }, [draftRevision]);
  const photoSendBlocked = androidPhoto.acquiring || androidPhoto.sending || Boolean(
    androidPhoto.snapshot && (!androidPhoto.recipient || effectiveLoading || photoConflictsWithDraft),
  );

  // 在“真正开始流”时再清空输入框，避免瞬间清空带来的不佳体验
  const streamStartCounter = useChatStore((s)=> s.streamStartCounter || 0);
  const lastStreamConvId = useChatStore((s)=> s.lastStreamConvId);
  useStreamStartDraftClear({
    streamStartCounter,
    lastStreamConvId,
    currentConvId,
    android,
    androidPhotoSnapshot: androidPhoto.snapshot,
    // A fresh closure every render, so the clear runs through the current
    // setInputValue / history / attachment / height wiring - exactly the
    // inline effect this replaces. The hook fires it at most once per stream
    // event, so switching conversations or resizing the box never replays it.
    onClear: (convId: string) => {
      setInputValue("");
      // The cleared box is a fresh baseline: undo after a send must not put the sent text back.
      historyRef.current = composerHistory("");
      setAttachedDocument(null);
      setAttachedImages([]);
      try { clearInputDraft(convId); } catch { /* noop */ }
      // A stream start clears the box; the height follows the same auto-growth path as typing
      // (a manual drag still wins), rather than collapsing to one row and bouncing back on the
      // next keystroke.
      adjustTextareaHeight();
    },
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      // A different conversation is a different draft, not an edit of this one: without this,
      // undo would carry text from one conversation into another.
      if (historyScopeRef.current !== historyScope) {
        historyScopeRef.current = historyScope;
        historyRef.current = composerHistory(inputValue);
      } else {
        historyRef.current = commitHistory(historyRef.current, inputValue);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [inputValue, conversationId, historyScope]);

  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    // The floor is a line count measured against the element's own metrics - two lines for
    // an empty composer - so it neither collapses to a one-row search field nor depends on a
    // constant that a font or density change silently invalidates.
    const styles =
      typeof window !== 'undefined' ? window.getComputedStyle(textarea) : ({} as CSSStyleDeclaration);
    const floor = Math.max(
      24,
      composerFloor({
        lineHeight: styles.lineHeight,
        fontSize: styles.fontSize,
        paddingTop: styles.paddingTop,
        paddingBottom: styles.paddingBottom,
      }),
    );
    const limit = Math.max(floor, maxInputHeight);
    // Measured with the scrollbar off. A scrollbar that appears while the box is still growing
    // takes width away from the text, so the same line wraps a word earlier, asks for one more
    // line, and pushes the box past the point where the scrollbar was needed - which removes it
    // again. The composer then flips height on every keystroke with nothing new on screen.
    textarea.style.overflowY = 'hidden';
    const previous = textarea.style.height;
    textarea.style.height = 'auto';
    const contentHeight = textarea.scrollHeight;
    textarea.style.height = previous;
    const nextHeight = nextInputHeight({
      contentHeight,
      floor,
      limit,
      manual: manualHeight,
    });
    // Write only what actually changed. A keystroke that does not change the box must not touch
    // layout at all - and resizing the host of an open IME composition mid-typing is exactly
    // what makes the preedit text jump.
    const nextStyleHeight = `${nextHeight}px`;
    if (previous !== nextStyleHeight) {
      textarea.style.height = nextStyleHeight;
    }
    textarea.style.maxHeight = `${limit}px`;
    textarea.style.overflowY = composerNeedsScrollbar({
      contentHeight,
      height: nextHeight,
    })
      ? 'auto'
      : 'hidden';
  }, [manualHeight, maxInputHeight]);

  useLayoutEffectOnClient(() => {
    adjustTextareaHeight();
  }, [inputValue, adjustTextareaHeight]);

  // The composer is what an input method types into, so it is what owns the composition state
  // that Enter and the undo shortcuts are checked against.
  useImeCompositionTarget(textareaRef);
  const [composing, setComposing] = useState(false);

  // MCP预热：当用户输入@mention时自动预热相关服务器
  useEffect(() => {
    if (!android && !composing && inputValue.includes('@')) {
      // 异步预热，不阻塞用户输入
      mcpPreheater.preheatFromInput(inputValue).catch(error => {
        console.debug('[ChatInput] MCP预热失败:', error);
      });
    }
  }, [inputValue, composing, android]);

  // shell_executor 预热：提前初始化 sandbox，减少“第一条工具卡片要等几秒才真正开跑”的体感
  useEffect(() => {
    try {
      if (!detectTauriEnvironment()) return;
      void getProcessSandbox().isAvailable().catch(() => {});
    } catch {
      // ignore
    }
  }, []);

  // Keep the viewport share in one place: the initial state and this handler used to disagree
  // (40% vs 60%), so the first window resize silently changed the ceiling.
  useEffect(() => {
    const onResize = () => setMaxInputHeight(composerMaxHeight(window.innerHeight));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 监听来自面板的内联变量赋值
  useEffect(() => {
    const handler = (e: any) => {
      const detail = (e as CustomEvent).detail as Record<string,string>;
      if (detail && typeof detail === 'object') {
        inlineVarsRef.current = detail;
      }
    };
    window.addEventListener('prompt-inline-vars', handler as any);
    return () => window.removeEventListener('prompt-inline-vars', handler as any);
  }, []);

  // Parse a leading prompt and its optional prose delimiter.
  const parseLeadingPrompt = (text: string):
    | { leadingSpace: string; token: string; varPart: string; postText: string; hasDelimiter: boolean; prefixRaw: string; postRaw: string; delimiterRaw: string }
    | null => {
    const m = text.match(/^(\s*)#([^\s#|｜]+)([\s\S]*)$/u);
    if (!m) return null;
    const leadingSpace = m[1] || '';
    const token = m[2];
    const tail = m[3] || '';
    const idx1 = tail.indexOf('|');
    const idx2 = tail.indexOf('｜');
    const cand = [idx1, idx2].filter((v) => v >= 0).sort((a, b) => a - b);
    if (cand.length > 0) {
      const idx = cand[0];
      const before = tail.slice(0, idx); // 原样保留（包含空格）
      const hasSpace = tail.charAt(idx + 1) === ' ';
      const delimiterRaw = tail.slice(idx, idx + 1 + (hasSpace ? 1 : 0));
      const afterRaw = tail.slice(idx + 1 + (hasSpace ? 1 : 0)); // 原样保留
      const varPart = before.trim();
      const postText = afterRaw.trim();
      return { leadingSpace, token, varPart, postText, hasDelimiter: true, prefixRaw: before, postRaw: afterRaw, delimiterRaw };
    }
    return { leadingSpace, token, varPart: tail.trim(), postText: '', hasDelimiter: false, prefixRaw: tail, postRaw: '', delimiterRaw: '' };
  };

  const composerQuery = !composing && !disabled && !isParsingDocument && composerSelection?.text === inputValue
    ? findComposerQuery(inputValue, composerSelection.caret)
    : null;
  const closeComposerPanel = () => setComposerSelection(null);
  const setComposerText = (text: string, caret: number) => {
    setInputValue(text);
    const el = textareaRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      if (!el.isConnected || el.value !== text) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  // A starter is tapped outside the composer, so the seed is how the start panel hands its text
  // in. Keyed on `at` so tapping the same starter twice still lands.
  const seedAt = starterSeed?.at;
  useEffect(() => {
    if (seedAt === undefined || !starterSeed) return;
    setComposerText(starterSeed.text, starterSeed.text.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedAt]);
  const openComposerPanel = (trigger: ComposerTrigger) => {
    const el = textareaRef.current;
    if (!el || el.disabled) return;
    const next = insertComposerTrigger(inputValue, el.selectionStart, el.selectionEnd, trigger);
    setComposerText(next.text, next.caret);
    setComposerSelection(next);
  };
  const pickComposerItem = (replacement: string) => {
    if (!composerQuery) return;
    const next = replaceComposerQuery(inputValue, composerQuery, replacement);
    closeComposerPanel();
    setComposerText(next.text, next.caret);
  };
  const overlayRef = useRef<HTMLDivElement>(null);
  const alignOverlay = useCallback(() => {
    const input = textareaRef.current;
    const mirror = overlayRef.current;
    if (!input || !mirror) return;
    // A classic desktop scrollbar consumes space, Android's floating one does not.
    // Keep fractional CSS widths instead of rounding the whole line to clientWidth.
    mirror.style.marginRight = `${input.offsetWidth - input.clientWidth}px`;
    mirror.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
  }, []);

  // 拖拽过程事件（全局监听，释放时清理）
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizing) return;
      e.preventDefault();
      const delta = resizing.startY - e.clientY; // 向上拖动增高
      const next = Math.max(MIN_INPUT_HEIGHT, resizing.startH + delta);
      setManualHeight(next);
      try { setSessionManualHeight(next); } catch { /* noop */ }
    };
    const onUp = () => setResizing(null);
    if (resizing) {
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizing]);

  // Keep the textarea overlay aligned with prompt and mention syntax.
  const parsedPrompt = parseLeadingPrompt(inputValue);
  const { mcp: hasMentionOverlay, skill: hasSkillMentionOverlay } = useMemo(
    () => hasInlineReferences(inputValue),
    [inputValue]
  );

  const showOverlay = !composing && Boolean(parsedPrompt || hasMentionOverlay || hasSkillMentionOverlay);
  useLayoutEffectOnClient(() => {
    if (showOverlay) alignOverlay();
  }, [showOverlay, inputValue, manualHeight, maxInputHeight, alignOverlay]);

  useLayoutEffectOnClient(() => {
    const input = textareaRef.current;
    if (!input || typeof ResizeObserver === 'undefined') return;
    // Width-only changes (sidebar, rotation) can rewrap an unchanged draft.
    // Ignore height notifications from our own measurement.
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      if (!width) return;
      adjustTextareaHeight();
      alignOverlay();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [alignOverlay, adjustTextareaHeight]);

  // 当进入编辑模式时，预填充内容
  useEffect(() => {
    if (editingMessage) {
      setInputValue(editingMessage.content);
      if (textareaRef.current) {
        textareaRef.current.focus();
      }
    }
  }, [editingMessage]);

  // 监听全局回填事件：当发送失败且AI无任何输出时，把用户文本回填输入框
  useEffect(() => {
    const handler = (e: Event) => {
      try {
        const detail = (e as CustomEvent<string>).detail;
        if (typeof detail === 'string') {
          setInputValue(detail);
          const el = textareaRef.current; if (el) { setTimeout(()=>{ el.focus(); el.selectionStart = el.selectionEnd = el.value.length; },0); }
        }
      } catch { /* noop */ }
    };
    window.addEventListener('chat-input-fill', handler as EventListener);
    return () => window.removeEventListener('chat-input-fill', handler as EventListener);
    // Re-register when the conversation changes: the fill must land in the
    // box of the conversation on screen, and setText belongs to that id.
  }, [setInputValue]);

  const handleSend = async () => {
    if (photoSendBlocked || (!inputValue.trim() && !attachedDocument && !androidPhoto.snapshot)) return;

    // 发送前检查
    if (onBeforeSendMessage) {
      const canSend = await onBeforeSendMessage();
      if (!canSend) {
        // 具体错误信息应由父组件处理和显示
        return;
      }
    }

    let userMessage = inputValue.trim();
    // Text the user typed and text a template produced are different things: naming a
    // skill only counts in the former.
    let shortcutRendered = false;

    // Render an exact saved shortcut when submitted without choosing from the panel.
    if (userMessage.startsWith('#')) {
      try {
        const prompts = usePromptStore.getState().prompts;
        const parsedForAfter = parseLeadingPrompt(userMessage);
        const token = parsedForAfter?.token.toLowerCase();
        const rest = parsedForAfter?.varPart ?? '';
        const afterTail = parsedForAfter && parsedForAfter.hasDelimiter && parsedForAfter.postText
          ? `\n${parsedForAfter.postText}`
          : '';
        const matched = token && prompts.find((p) => p.shortcuts?.some((s) => s.toLowerCase() === token));
        if (matched) {
          // 解析变量：key=value 或 位置参数（支持 | 与 ｜）
          const inline: Record<string,string> = {};
          const varRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s]+))/gu;
          let m: RegExpExecArray | null;
          while ((m = varRe.exec(rest))) { inline[m[1]] = (m[3] ?? m[4] ?? m[5] ?? '').toString(); }
          let values: Record<string,string> = {};
          const keys: string[] = (() => {
            // 优先元数据中定义的顺序
            if (Array.isArray(matched.variables) && matched.variables.length>0) return matched.variables.map((v:any)=>v.key);
            const pattern = /\{\{\s*([^\s{}=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^}]+)))?\s*\}\}/gu;
            const ks: string[] = []; let mm: RegExpExecArray | null;
            while ((mm = pattern.exec(String(matched.content||'')))) { const k = mm[1]; if (k && !ks.includes(k)) ks.push(k); }
            return ks;
          })();
          // 位置参数
          if (Object.keys(inline).length === 0 && rest) {
            const pos = /[|｜]/.test(rest) ? rest.split(/[|｜]/g).map(s=>s.trim()).filter(Boolean) : [rest];
            values = Object.fromEntries(keys.map((k, idx)=> [k, pos[idx] ?? '']));
          } else {
            // 合并默认值
            const defaults: Record<string,string> = Object.fromEntries((matched.variables||[]).map((v:any)=> [v.key, v.defaultValue ?? '']));
            values = { ...defaults, ...inline };
          }
          const rendered = renderPromptContent(String(matched.content||''), values);
          if (rendered && rendered.trim()) {
            // 同步“发送”动作的行为：若存在“| ”后的文本且模板未显式消化它，也要附加到末尾
            userMessage = `${rendered.trim()}${afterTail}`;
            shortcutRendered = true;
            // 计数一次使用（兜底渲染也算使用）
            try { usePromptStore.getState().touchUsage(matched.id as string); } catch {}
          }
        }
      } catch { /* noop */ }
    }

    // A `/skill-id` is how the user names a skill. The model gets the request, not the
    // token: a bare `/pdf-forms` carries no instruction, and leaving it in has the model
    // guess whether it is a path or a command. The name reaches the prompt as a fact.
    // Skipped when a shortcut rendered: `/api` sitting in somebody's saved template is
    // not that user naming a skill called `api`.
    let explicitSkillIds: string[] = [];
    try {
      if (!shortcutRendered) {
        const skillManager = getSkillManager();
        await skillManager.initialize();
        const taken = takeSkillCommands(
          userMessage,
          skillManager.getEnabledSkills(),
        );
        if (taken.explicitIds.length > 0) {
          explicitSkillIds = taken.explicitIds;
          userMessage = taken.text;
        }
      }
    } catch {
      /* no skills available: send the text as typed */
    }

    if (androidPhoto.snapshot) {
      await androidPhoto.submit(
        androidPhoto.snapshot,
        userMessage || t('androidPhoto.message'),
        (content, options) => onSendMessage(
          content,
          undefined,
          selectedKnowledgeBase ? { id: selectedKnowledgeBase.id, name: selectedKnowledgeBase.name } : undefined,
          { ...options, planOnly, explicitSkillIds },
        ),
      );
      return;
    }

    const sendFiles = (send: (callbacks: AttachmentCallbacks) => void | Promise<void>) =>
      sendFileDraft(files, { text: inputValue, images: attachedImages, document: attachedImages.length ? null : attachedDocument }, () => {
        // Detach only the submitted items, never a newer draft or a different chat.
        if (liveRevision.current === draftRevision) {
          setInputValue('');
          historyRef.current = composerHistory('');
        }
        if (attachedImages.length) setAttachedImages(current => current.filter(item => !attachedImages.includes(item)));
        else setAttachedDocument(current => current === attachedDocument ? null : current);
      }, send);
    const sendingFiles = attachedImages.length > 0 || Boolean(attachedDocument && !editingMessage);
    if (attachedImages.length > 0) {
      const imagesData = attachedImages.map(img => img.dataUrl);
      await sendFiles(callbacks => onSendMessage(userMessage || '[图片]', undefined, selectedKnowledgeBase ? { id: selectedKnowledgeBase.id, name: selectedKnowledgeBase.name } : undefined, { ...callbacks, images: imagesData, planOnly, explicitSkillIds }));
    } else if (editingMessage) {
      // 编辑模式下，保留原引用信息
      const docRef = editingMessage.documentReference
        ? {
            documentReference: editingMessage.documentReference,
            contextData: editingMessage.contextData || ''
          }
        : undefined;
      await onSendMessage(
        userMessage,
        docRef,
        editingMessage.knowledgeBaseReference,
        { planOnly, explicitSkillIds }
      );
      // 退出编辑模式
      onCancelEdit?.();
    } else if (attachedDocument) {
      // 可选：自动拼接文档预览到提示词
      let contentToSend = userMessage;
      try {
        const cfg = getCurrentKnowledgeBaseConfig();
        if (cfg.documentProcessing.autoAttachDocumentPreview) {
          const { preview } = createSafePreview(attachedDocument.content, cfg.documentProcessing.previewTokenLimit);
          contentToSend = `${userMessage}\n\n[Document Preview]\n${preview}`;
        }
      } catch { /* noop */ }

      await sendFiles(callbacks => onSendMessage(contentToSend, {
        documentReference: {
          fileName: attachedDocument.name,
          fileType: attachedDocument.name.split('.').pop() || 'unknown',
          fileSize: attachedDocument.fileSize,
          summary: attachedDocument.summary
        },
        contextData: attachedDocument.content,
        sourceContent: attachedDocument.fullContent,
        sourceBytes: attachedDocument.bytes,
      }, selectedKnowledgeBase ? { id: selectedKnowledgeBase.id, name: selectedKnowledgeBase.name } : undefined, { ...callbacks, planOnly, explicitSkillIds }));
    } else {
      // 普通消息，如果有选中的知识库则传递
      await onSendMessage(userMessage, undefined, selectedKnowledgeBase ? { id: selectedKnowledgeBase.id, name: selectedKnowledgeBase.name } : undefined, { planOnly, explicitSkillIds });
    }

    // onSendMessage only resolves after the supplement and its attachments are
    // durable, so every accepted input can now be cleared consistently.
    if (effectiveLoading) {
      if (!sendingFiles && liveRevision.current === draftRevision) {
        setInputValue('');
        if (currentConvId) clearInputDraft(currentConvId);
      }
    }

    // 不立即把高度重置为 auto，保持用户手动高度（或让 onStart 信号处理）

    // 如果会话提示词为 oneOff，则清除
    try {
      const convId = conversationId;
      if (convId) {
        const conv = useChatStore.getState().conversations.find((c:any)=>c.id===convId);
        const applied = conv?.system_prompt_applied;
        if (applied?.mode === 'oneOff') {
          useChatStore.getState().updateConversation(convId, { system_prompt_applied: null } as any);
        }
      }
      } catch { /* noop */ }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Ctrl+Z / Cmd+Z undo, Ctrl+Shift+Z (and Ctrl+Y on Windows) redo - while the composer is
    // the thing being typed in. Prevented here so the browser does not also undo underneath.
    //
    // Every one of these keys belongs to the user, not to the input method: an Enter that only
    // accepted a candidate must not send, and a Ctrl+Z the IME swallowed must not step the
    // composer's own history. See @/lib/ime for why `isComposing` alone misses it.
    const composing = isImeComposition(e);
    const shortcut = composing ? null : historyShortcut(e);
    if (shortcut) {
      // Whatever is on screen right now is part of the user's text, so commit it before
      // stepping - otherwise a Ctrl+Z within the debounce window throws away what was just
      // typed and cannot redo it.
      historyRef.current =
        historyScopeRef.current === historyScope
          ? commitHistory(historyRef.current, inputValue)
          : composerHistory(inputValue);
      historyScopeRef.current = historyScope;
      const step =
        shortcut === "undo" ? undoHistory(historyRef.current) : redoHistory(historyRef.current);
      if (step === historyRef.current) return; // nothing to do: let the browser try
      e.preventDefault();
      historyRef.current = step;
      setInputValue(step.present);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(step.present.length, step.present.length);
        adjustTextareaHeight();
      });
      return;
    }
    if (!android && !composing && e.key === "Enter" && !e.shiftKey) {
      if (composerQuery) { e.preventDefault(); return; }
      e.preventDefault();
      handleSend();
    }
  };


  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    for (const file of files) {
      await appendImageFromBlob(file, file.name);
    }
    e.target.value = "";
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // 检查是否是可解析的文档类型
    const fileExtension = file.name.toLowerCase().split('.').pop();
    const supportedTypes = ['pdf', 'docx', 'md', 'markdown', 'txt', 'json', 'csv', 'xlsx', 'xls', 'html', 'htm', 'rtf', 'epub'];
    if (file.size > MAX_DOCUMENT_ATTACHMENT_BYTES) {
      toast.error(t('chatAttachment.documentTooLarge'), {
        description: documentAttachmentSizeLimit(useLocaleStore.getState().locale, MAX_DOCUMENT_ATTACHMENT_BYTES),
      });
      e.target.value = "";
      return;
    }

    if (supportedTypes.includes(fileExtension || '')) {
      // 处理文档解析
      await handleDocumentParsing(file);
    } else if (onFileUpload) {
      // 处理其他类型文件上传
      onFileUpload(file);
    }

    e.target.value = "";
  };

  const handleDocumentParsing = async (file: File) => {
    setIsParsingDocument(true);

    try {
      const { DocumentParser } = await import('@/lib/documentParser');
      const result = await DocumentParser.parseFileObject(file, { maxFileSize: MAX_DOCUMENT_ATTACHMENT_BYTES, timeoutMs: 30_000 });

      if (result.success && result.content) {
        const summary = DocumentParser.getDocumentSummary(result.content, 150);
        // 生成安全预览，防止误把超长文本拼进后续提示词
        const { preview } = createSafePreview(result.content, 6000);

        setAttachedDocument({
          name: file.name,
          content: DocumentParser.cleanDocumentContent(preview),
          fullContent: DocumentParser.cleanDocumentContent(result.content),
          summary,
          fileSize: file.size,
          bytes: new Uint8Array(await file.arrayBuffer()),
        });
      } else {
        const currentLocale = useLocaleStore.getState().locale;
        toast.error(translate(currentLocale, 'chatAttachment.documentParseFailed'), {
          description: result.success
            ? translate(currentLocale, 'chatAttachment.documentEmpty')
            : documentAttachmentErrorDescription(currentLocale, result.failure),
        });
      }

      // 自动聚焦到文本输入框
      if (textareaRef.current) {
        textareaRef.current.focus();
      }

    } catch (error) {
      console.error('文档解析失败:', error);
      const currentLocale = useLocaleStore.getState().locale;
      toast.error(translate(currentLocale, 'chatAttachment.documentParseFailed'), {
        description: error instanceof Error ? error.message : translate(currentLocale, 'error.unknown'),
      });
    } finally {
      setIsParsingDocument(false);
    }
  };

  const removeAttachedDocument = () => {
    setAttachedDocument(null);
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (android || !el) return;
    const onPaste = async (e: ClipboardEvent) => {
      try {
        if (!e.clipboardData) return;
        const items = Array.from(e.clipboardData.items || []);
        const imageItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
        if (!imageItem) return;
        e.preventDefault();
        const file = imageItem.getAsFile();
        if (!file) return;
        imagePasteGuardRef.current = true;
        await appendImageFromBlob(file, file.name || 'pasted.png');
      } catch { /* noop */ } finally {
        setTimeout(()=>{ imagePasteGuardRef.current = false; }, 0);
      }
    };
    const onDragOver = (e: DragEvent) => {
      const dt = e.dataTransfer; if (!dt) return;
      const hasFile = Array.from(dt.items || []).some((it)=> it.kind==='file');
      if (hasFile || dt.getData('text/uri-list')) { e.preventDefault(); dt.dropEffect = 'copy'; }
    };
    const onDrop = async (e: DragEvent) => {
      const dt = e.dataTransfer; if (!dt) return;
      const files = Array.from(dt.files || []);
      const images = files.filter(f=> f.type.startsWith('image/'));
      if (images.length>0) { e.preventDefault(); for (const f of images) await appendImageFromBlob(f, f.name||'dropped.png'); return; }
      const url = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (url && /^(https?:|data:)/i.test(url)) { e.preventDefault(); try { const resp = await fetch(url); const blob = await resp.blob(); if (blob.type.startsWith('image/')) await appendImageFromBlob(blob, `dropped-${Date.now()}.${(blob.type.split('/')[1]||'png')}`); } catch { /* noop */ } }
    };
    el.addEventListener('paste', onPaste as any);
    el.addEventListener('dragover', onDragOver as any);
    el.addEventListener('drop', onDrop as any);
    return () => {
      el.removeEventListener('paste', onPaste as any);
      el.removeEventListener('dragover', onDragOver as any);
      el.removeEventListener('drop', onDrop as any);
    };
  }, [android, textareaRef.current]);

  return (
    <div className={cn(
      "input-area chat-content mb-5",
      disabled && "opacity-45 pointer-events-none"
    )}>
      {/* 编辑模式提示栏 */}
      {editingMessage && (
        <div className="flex items-center justify-between bg-yellow-50 dark:bg-yellow-900/40 border border-yellow-300 dark:border-yellow-700 text-xs text-yellow-800 dark:text-yellow-200 rounded-md px-3 py-1 mb-2">
          <span>{t('chatComposer.editingMessage')}</span>
          <button className="text-xs underline" onClick={onCancelEdit}>{t('chatComposer.cancelEdit')}</button>
        </div>
      )}

      {android && (
        <AndroidDocumentAttachmentStatus
          state={androidDocument.state}
          disabled={disabled || effectiveLoading}
          onRemove={androidDocument.remove}
        />
      )}

      {/* 已移除输入框上方“长条附加项”（知识库/工作目录/文档），仅在下方彩色标签条展示 */}

      {android && (
        <AndroidPhotoPreview
          photo={androidPhoto.snapshot?.photo}
          providerName={providerName}
          modelId={modelId}
          status={androidPhoto.support}
          feedback={androidPhoto.acquiring ? 'acquiring' : androidPhoto.snapshot && effectiveLoading ? 'busy' : androidPhoto.snapshot && photoConflictsWithDraft ? 'other_attachment' : androidPhoto.feedback}
          disabled={androidPhoto.acquiring || androidPhoto.sending}
          onRemove={androidPhoto.remove}
        />
      )}
      {attachedImages.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-2">
          {attachedImages.map((img, idx) => (
            <div key={idx} className="relative group">
              <img src={img.dataUrl} alt={t('chatAttachment.image')} className="w-24 h-24 object-cover rounded-md" />
              <button
                className="absolute -top-2 -right-2 bg-red-600 text-white rounded-full w-5 h-5 text-xs hidden group-hover:block"
                aria-label={t('chatAttachment.removeImage').replace('{name}', () => img.name)}
                onClick={() => setAttachedImages(prev => prev.filter((_, i) => i !== idx))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 文档附加展示已移至下方彩色标签条 */}

      {/* 本对话的附件选择状态：紧凑 chips，选择/更换/取消都在附件面板里 */}
      {android && (
        <AndroidAttachmentChips
          photoBatch={androidAttachments.photoBatch}
          directory={androidAttachments.directory}
        />
      )}

      <div
        className="relative flex w-full overflow-hidden rounded-2xl border border-slate-300/40 dark:border-slate-600/40 bg-white/30 dark:bg-slate-900/35 hover:border-slate-400/50 dark:hover:border-slate-500/50 focus-within:border-sky-400/45 dark:focus-within:border-sky-400/40 focus-within:ring-0 transition-colors duration-200 composer-box"
        onDragOver={(e) => {
          if (android) return;
          const dt = (e as React.DragEvent).dataTransfer;
          if (!dt) return;
          const hasFile = Array.from(dt.items || []).some((it) => it.kind === "file");
          if (hasFile || dt.getData("text/uri-list")) {
            e.preventDefault();
            dt.dropEffect = "copy";
          }
        }}
        onDrop={async (e) => {
          if (android) return;
          const dt = (e as React.DragEvent).dataTransfer;
          if (!dt) return;
          const files = Array.from(dt.files || []);
          const imgs = files.filter((f) => f.type.startsWith("image/"));
          if (imgs.length > 0) {
            e.preventDefault();
            for (const f of imgs) await appendImageFromBlob(f, f.name || "dropped.png");
            return;
          }
          const url = dt.getData("text/uri-list") || dt.getData("text/plain");
          if (url && /^(https?:|data:)/i.test(url)) {
            e.preventDefault();
            try {
              const resp = await fetch(url);
              const blob = await resp.blob();
              if (blob.type.startsWith("image/"))
                await appendImageFromBlob(blob, `dropped-${Date.now()}.${blob.type.split("/")[1] || "png"}`);
            } catch {
              /* noop */
            }
          }
        }}
      >
        {/* 顶部拖拽手柄：按住可向上/下调整高度，封顶 60vh */}
        <div
          className={cn("absolute top-0 left-0 right-0 h-2 cursor-n-resize z-[3]", android && "hidden")}
          onMouseDown={(e) => {
            if (disabled) return;
            const el = textareaRef.current; if (!el) return;
            const cs = parseFloat(getComputedStyle(el).height || '0');
            setResizing({ startY: e.clientY, startH: cs || MIN_INPUT_HEIGHT });
          }}
          onDoubleClick={() => { setManualHeight(null); setSessionManualHeight(null); setResizing(null); setTimeout(adjustTextareaHeight, 0); }}
        />
        <SlashPromptPanel
          open={composerQuery?.trigger === '#'}
          onOpenChange={closeComposerPanel}
          onSelect={(id, opts) => {
            const merged = { ...(inlineVarsRef.current||{}) };
            inlineVarsRef.current = {};
            const action = opts?.action || 'apply';
            if (action === 'fill') {
              const prompt = usePromptStore.getState().prompts.find(p=>p.id===id);
              if (prompt) {
                // 渲染内容
                let variableValues: Record<string,string> = merged as any;
                const pos = (merged as any).__positional as string[] | undefined;
                if (Array.isArray(pos)) {
                  const pattern = /\{\{\s*([^\s{}=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^}]+)))?\s*\}\}/gu;
                  const keys: string[] = [];
                  let m: RegExpExecArray | null;
                  while ((m = pattern.exec(String(prompt.content||'')))) { const k = m[1]; if (k && !keys.includes(k)) keys.push(k); }
                  if (keys.length > 0) {
                    variableValues = Object.fromEntries(keys.map((k, idx)=> [k, pos[idx] ?? '']));
                  } else if (prompt.variables && prompt.variables.length > 0) {
                    variableValues = Object.fromEntries((prompt.variables||[]).map((v:any, idx:number)=> [v.key, pos[idx] ?? v.defaultValue ?? '']));
                  }
                }
                const rendered = (renderPromptContent as any)(prompt.content, variableValues);
                if (rendered && rendered.trim()) {
                  pickComposerItem(rendered);
                  // 计数一次使用（代入即视为使用）
                  try { usePromptStore.getState().touchUsage(id); } catch {}
                }
              }
              closeComposerPanel();
              return;
            }
            if (action === 'send') {
              // 直接发送一次：渲染提示词内容并发送
              const prompt = usePromptStore.getState().prompts.find(p=>p.id===id);
              if (prompt) {
                let variableValues: Record<string,string> = merged as any;
                const pos = (merged as any).__positional as string[] | undefined;
                if (Array.isArray(pos)) {
                  // 优先使用模板中的 {{var}} 顺序推导键名
                  const pattern = /\{\{\s*([^\s{}=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^}]+)))?\s*\}\}/gu;
                  const keys: string[] = [];
                  let m: RegExpExecArray | null;
                  while ((m = pattern.exec(String(prompt.content||'')))) { const k = m[1]; if (k && !keys.includes(k)) keys.push(k); }
                  if (keys.length > 0) {
                    variableValues = Object.fromEntries(keys.map((k, idx)=> [k, pos[idx] ?? '']));
                  } else if (prompt.variables && prompt.variables.length > 0) {
                    variableValues = Object.fromEntries((prompt.variables||[]).map((v:any, idx:number)=> [v.key, pos[idx] ?? v.defaultValue ?? '']));
                  }
                }
                const rendered = (renderPromptContent as any)(prompt.content, variableValues);
                if (rendered && rendered.trim()) {
                  // 组装：若存在 "| " 分隔的后续文本，将其按换行拼接
                  const parsed = parseLeadingPrompt(inputValue);
                  const after = parsed && parsed.hasDelimiter && parsed.postText ? `\n${parsed.postText}` : '';
                  // 只设置一次，避免随后 strip 再次覆盖导致丢失后续文本
                  setInputValue(`${rendered}${after}`);
                  // 计数一次使用
                  try { usePromptStore.getState().touchUsage(id); } catch {}
                  // A draft photo is sent only through the explicit Send button.
                  if (!androidPhoto.snapshot && !androidPhoto.acquiring) {
                    setTimeout(() => { handleSend(); }, 0);
                  }
                }
              }
              closeComposerPanel();
              return;
            }
            // Applying a system prompt requires an existing conversation.
            if (!currentConvId) { closeComposerPanel(); return; }
            const mode = opts?.mode || 'permanent';
            try {
              const prompt = usePromptStore.getState().prompts.find(p=>p.id===id);
              let variableValues: Record<string,string> = merged as any;
              const pos = (merged as any).__positional as string[] | undefined;
               if (prompt && Array.isArray(pos)) {
                const pattern = /\{\{\s*([^\s{}=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^}]+)))?\s*\}\}/gu;
                const keys: string[] = [];
                let m: RegExpExecArray | null;
                while ((m = pattern.exec(String(prompt.content||'')))) { const k = m[1]; if (k && !keys.includes(k)) keys.push(k); }
                if (keys.length > 0) {
                  variableValues = Object.fromEntries(keys.map((k, idx)=> [k, pos[idx] ?? '']));
                } else if (prompt.variables && prompt.variables.length > 0) {
                  variableValues = Object.fromEntries((prompt.variables||[]).map((v:any, idx:number)=> [v.key, pos[idx] ?? v.defaultValue ?? '']));
                }
              }
              useChatStore.getState().updateConversation(currentConvId, { system_prompt_applied: { promptId: id, variableValues, mode } as any });
              pickComposerItem('');
              toast.success(t(mode === 'oneOff' ? 'chatComposer.promptAppliedOnce' : 'chatComposer.promptApplied'));
            } catch {}
            closeComposerPanel();
          }}
          anchorRef={textareaRef as any}
          queryText={composerQuery?.trigger === '#' ? `#${composerQuery.query}` : ''}
        />
        {showOverlay && (
          <div aria-hidden="true" className="absolute inset-0 pointer-events-none select-none overflow-hidden">
            <div
              data-composer-overlay
              ref={overlayRef}
              className={cn(
                composerTextLayout,
                android ? "pb-12" : "pb-9",
                /\r?\n$/.test(inputValue) &&
                  "after:content-['\\A'] after:whitespace-pre",
              )}
            >
              {parsedPrompt ? (
                <>
                  {parsedPrompt.leadingSpace}
                  <span className="rounded-sm bg-amber-100/90 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200" style={{ boxShadow: '0 0 0 3px rgba(251, 191, 36, 0.2)' }}>
                    {inputValue.slice(parsedPrompt.leadingSpace.length, inputValue.length - parsedPrompt.postRaw.length)}
                  </span>
                  {renderInlineReferencesForOverlay(parsedPrompt.postRaw)}
                </>
              ) : renderInlineReferencesForOverlay(inputValue)}
            </div>
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={inputValue}
          data-highlighted={showOverlay || undefined}
          onScroll={alignOverlay}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(e) => {
            setComposing(false);
            setComposerSelection({ text: e.currentTarget.value, caret: e.currentTarget.selectionStart });
          }}
          onBlur={() => setComposing(false)}
          onChange={(e) => {
            const { value: text, selectionStart: caret } = e.currentTarget;
            // A dismissed keyboard can omit compositionend. The next committed
            // input must still restore highlighting and panel matching.
            if (composing && (e.nativeEvent as InputEvent).isComposing === false) setComposing(false);
            setInputValue(text);
            setComposerSelection({ text, caret });
          }}
          onSelect={(e) => {
            if (composerSelection?.text === e.currentTarget.value && e.currentTarget.selectionStart !== composerSelection.caret) {
              closeComposerPanel();
            }
          }}
          onKeyDown={handleKeyDown}
          enterKeyHint={android ? "enter" : undefined}
          placeholder={t(disabled ? 'chatComposer.chooseModelFirst' : 'chatComposer.sendMessage')}
          className={cn(
            composerTextLayout,
            android ? "pb-12" : "pb-9",
            "relative z-[1] w-full resize-none rounded-lg border-0 bg-transparent focus:outline-none transition-colors duration-0 placeholder:text-[13px] placeholder:text-slate-400 dark:placeholder:text-slate-500",
            showOverlay ? "text-transparent caret-slate-900 dark:caret-slate-100 [&::selection]:bg-blue-200/30 dark:[&::selection]:bg-blue-800/30 [&::selection]:text-transparent" : "text-slate-900 dark:text-slate-100"
          )}
          rows={1}
          disabled={disabled || isParsingDocument}
        />
        {composerQuery?.trigger === '@' && (
          <McpMentionPanel
            key={workspaceDirectory}
            showMcp={!android}
            anchorRef={textareaRef}
            filterQuery={composerQuery.query}
            workspaceDirectory={workspaceDirectory}
            onSelect={(name) => pickComposerItem(`@${name} `)}
            onSelectFile={(path) => pickComposerItem(`${JSON.stringify(path)} `)}
            onBrowse={() => {
              const next = replaceComposerQuery(inputValue, composerQuery, '@');
              setComposerText(next.text, next.caret);
              setComposerSelection(next);
            }}
            onClose={closeComposerPanel}
          />
        )}
        <SkillMentionPanel
          open={composerQuery?.trigger === '/'}
          anchorRef={textareaRef as any}
          filterQuery={composerQuery?.trigger === '/' ? composerQuery.query : ''}
          onSelect={(skill: Skill) => pickComposerItem(`/${skill.id} `)}
          onClose={closeComposerPanel}
        />
        {/* 左下角工具栏：次要能力统一弱图标 */}
        <div className={cn("absolute left-2 sm:left-3 z-[2] flex items-center gap-0.5", android ? "bottom-1" : "bottom-2.5")}>
          {/* 仅规划开关：运行期间锁定，避免同一回合改变执行语义 */}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setPlanOnly(!planOnly, currentConvId)}
            disabled={disabled || effectiveLoading}
            className={cn(
              "composer-tool h-8 w-8 rounded-md border-0 bg-transparent shadow-none hover:bg-slate-100 dark:hover:bg-slate-800",
              planOnly && "text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40"
            )}
            title={t(planOnly ? 'chatComposer.planOnlyHint' : 'chatComposer.planOnly')}
            aria-label={t(planOnly ? 'chatComposer.disablePlanOnly' : 'chatComposer.enablePlanOnly')}
          >
            <ListChecks className="w-4 h-4" />
          </Button>

          {/* 附件菜单 */}
          <AttachmentMenu
            open={attachmentMenuOpen}
            onOpenChange={setAttachmentMenuOpen}
            disabled={disabled || effectiveLoading}
            isParsingDocument={android ? androidDocument.state?.busy : isParsingDocument}
            hasDocument={!!attachedDocument}
            selectedKnowledgeBase={selectedKnowledgeBase}
            onOpenComposerPanel={openComposerPanel}
            onPickImage={android ? () => void androidPhoto.acquire('pick') : () => imageInputRef.current?.click()}
            onCapturePhoto={android ? () => void androidPhoto.acquire('capture') : undefined}
            photoActionsDisabled={androidPhoto.acquiring || androidPhoto.sending}
            androidAttachments={android ? androidAttachments : undefined}
            onPickDocument={android ? androidDocument.pick : () => fileInputRef.current?.click()}
            documentLabel={android ? t('androidDocument.attach') : undefined}
            documentDescription={android ? t('androidDocument.formats') : undefined}
            onSelectKnowledgeBase={(kb) => {
              if (kb) {
                selectKnowledgeBase(kb);
              } else {
                removeSelectedKnowledgeBase();
              }
            }}
          />

          {/* 网络搜索 */}
          <WebSearchToggle
            conversationId={conversationId}
            disabled={disabled || effectiveLoading}
          />

          {/* MCP servers are not exposed on Android yet. */}
          {!android && (
            <McpQuickToggle
              onInsertMention={(name) => {
                const el = textareaRef.current;
                if (!el) return;
                const start = el.selectionStart || 0;
                const end = el.selectionEnd || 0;
                const mention = `@${name} `;
                const next = inputValue.slice(0, start) + mention + inputValue.slice(end);
                setComposerText(next, start + mention.length);
              }}
            />
          )}

          {/* 输入框齿轮按钮已移除：会话参数入口迁移到右上角三点菜单 */}

          {/* 隐藏的文件输入 */}
          {!android && (
            <input
              type="file"
              ref={imageInputRef}
              onChange={handleImageUpload}
              className="hidden"
              accept="image/*"
              disabled={disabled}
            />
          )}
          {!android && (
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileUpload}
              className="hidden"
              accept=".pdf, .docx, .md, .markdown, .txt, .json, .csv, .xlsx, .xls, .html, .htm, .rtf, .epub"
              disabled={disabled}
            />
          )}
        </div>
        <div className={cn("absolute right-2 sm:right-3 z-[2] flex items-center gap-1.5 sm:gap-2", android ? "bottom-1" : "bottom-2.5")} data-composer-send>
            {currentConvId && (
              <ContextCompressionButton
                conversationId={currentConvId}
                providerName={providerName}
                modelId={modelId}
                disabled={disabled}
              />
            )}
            {tokenCount > 0 && (
              <span className="text-[10px] text-slate-400 dark:text-slate-500 mr-1 select-none font-mono tabular-nums hidden sm:inline">
                T:{tokenCount}
              </span>
            )}
            {effectiveLoading ? (
              <div className="flex items-center gap-2">
                {isStoppingGeneration && (
                  <span className="hidden sm:inline text-[10px] text-amber-600 dark:text-amber-400 max-w-[180px] leading-tight text-right">
                    {t('chatComposer.stoppingGeneration')}
                  </span>
                )}
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400 select-none">
                  <span className="relative inline-flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-slate-400 opacity-60 animate-ping" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-slate-500" />
                  </span>
                  {t('chatComposer.processing')}
                </span>
                {!photoSendBlocked && (inputValue.trim() || attachedDocument) && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleSend}
                    className={cn("composer-tool rounded-md border-0 bg-transparent text-slate-600 shadow-none hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800", android ? "size-10" : "size-8")}
                    title={t('chatComposer.queueSupplement')}
                    aria-label={t('chatComposer.queueSupplement')}
                  >
                    <Send className="w-4 h-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onStopGeneration}
                  className={cn(
                    "composer-tool rounded-md border-0 bg-transparent shadow-none hover:bg-transparent dark:hover:bg-transparent",
                    android ? "size-10" : "size-8",
                    "text-slate-600 dark:text-slate-300"
                  )}
                  title={t(isStoppingGeneration ? 'chatComposer.stoppingGeneration' : 'chatComposer.stop')}
                  aria-label={t(isStoppingGeneration ? 'chatComposer.stoppingGeneration' : 'chatComposer.stopGeneration')}
                >
                  <StopCircle className="w-5 h-5" />
                </Button>
              </div>
            ) : disabled ? (
              <div
                className="composer-tool h-8 w-8 rounded-md text-slate-400 dark:text-slate-500 flex items-center justify-center"
                aria-hidden
              >
                <Send className="w-4 h-4" />
              </div>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                onClick={handleSend}
                disabled={photoSendBlocked || (!inputValue.trim() && !attachedDocument && !androidPhoto.snapshot)}
                className={cn(
                  "composer-tool composer-send rounded-md border-0 shadow-none transition-colors",
                  android ? "size-10" : "size-8",
                  (photoSendBlocked || (!inputValue.trim() && !attachedDocument && !androidPhoto.snapshot))
                    ? "pointer-events-none bg-transparent text-slate-300 dark:text-slate-600"
                    : "bg-sky-600 text-white hover:bg-sky-500 dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-white"
                )}
                title={android ? t('chatComposer.send') : t('chatComposer.sendShortcut')}
                aria-label={t('chatComposer.sendMessage')}
              >
                <Send className="w-4 h-4" />
              </Button>
          )}

        </div>
      </div>

      {/* 已启用能力标签条 */}
      <ActiveCapabilitiesBar
        // 状态栏仅展示“附加内容”，搜索/MCP 入口在输入框按钮处
        widthAnchorEl={textareaRef.current}
        webSearchEnabled={false}
        selectedKnowledgeBase={selectedKnowledgeBase}
        availableKnowledgeBases={knowledgeBaseOptions}
        onRemoveKnowledgeBase={removeSelectedKnowledgeBase}
        onSelectKnowledgeBase={(id) => {
          const kb = allKnowledgeBases.find(k => k.id === id);
          if (kb) selectKnowledgeBase(kb);
        }}
        attachedDocument={attachedDocument ? { name: attachedDocument.name, fileSize: attachedDocument.fileSize } : undefined}
        onRemoveDocument={() => removeAttachedDocument()}
        enabledMcpServers={[]}
      />

      {showStarterActions && !android && !disabled && !effectiveLoading && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5" data-chat-starter-actions>
          <Button type="button" variant="ghost" size="sm" disabled={isParsingDocument}
            className="gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => workspaceDirectory ? openComposerPanel('@') : setAttachmentMenuOpen(true)}>
            {workspaceDirectory ? <FolderOpen aria-hidden="true" className="size-3.5" /> : <Paperclip aria-hidden="true" className="size-3.5" />}
            {t(workspaceDirectory ? 'chatStarter.workspaceFiles' : 'chatStarter.attach')}
            {workspaceDirectory && <kbd className="rounded border border-border px-1 text-[11px] leading-4">@</kbd>}
          </Button>
          {/* Prompt templates insert a '#' trigger that only the desktop composer resolves. */}
          {!android && (
            <Button type="button" variant="ghost" size="sm" disabled={isParsingDocument}
              className="gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => openComposerPanel('#')}>
              <Bookmark aria-hidden="true" className="size-3.5" />
              {t('chatStarter.prompts')}
              <kbd className="rounded border border-border px-1 text-[11px] leading-4">#</kbd>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
