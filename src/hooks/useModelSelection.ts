import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useChatStore } from "@/store/chatStore";
import { useProviderMetaStore } from '@/store/providerMetaStore';
import { useProviderStore } from '@/store/providerStore';
import { selectPickableModels } from '@/lib/provider/modelPickerVisibility';
import type { ProviderMetadata } from '@/lib/metadata/types';

// Helper: 校验模型是否在指定 provider 下有效（若未提供 provider，则在所有 provider 下查找）
const isModelValid = (
  modelId: string | null | undefined,
  metadata: ProviderMetadata[],
  providerName?: string | null
): boolean => {
  if (!modelId || !metadata || metadata.length === 0) return false;
  if (providerName) {
    const p = metadata.find((pp) => pp.name === providerName);
    return !!p && p.models.some((m: any) => m.name === modelId);
  }
  for (const provider of metadata) {
    if (provider.models.some((m: any) => m.name === modelId)) return true;
  }
  return false;
};

export const useModelSelection = () => {
  const [llmInitialized, setLlmInitialized] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [persistentLastPair, setPersistentLastPair] = useState<{provider: string; modelId: string} | null>(null);
  const [currentProviderName, setCurrentProviderName] = useState<string>('');
  // 标记是否已完成从存储读取的初始化，避免在初始化阶段把 provider 覆盖成“第一个匹配项”
  const [storageInitialized, setStorageInitialized] = useState(false);

  // 统一来源：使用 providerMetaStore，并在读取时过滤不可见项，保证与设置页一致
  const allMetadataRaw = useProviderMetaStore((s)=>s.list as unknown as ProviderMetadata[]);
  // Two projections of the same visible providers (#214): the catalog keeps
  // every model row and its effective flag - what the enablement panel and the
  // count lines read - and the chooser list narrows it to the rows the user
  // left on. Counting or paneling from the narrowed list would read a provider
  // with nothing enabled as one with no models at all.
  const catalogMetadata = useMemo(
    () => (allMetadataRaw || []).filter((p: any) => p?.isVisible !== false),
    [allMetadataRaw]
  );
  // A model the user turned off must stop being selectable here, not in the view: the
  // list below also feeds `isModelValid`, the initial-model ladder, `handleModelChange`
  // and the composer's model-label lookup, so filtering at the source is what keeps
  // those from disagreeing about a disabled model. The rule itself lives in
  // `modelPickerVisibility`, which the chooser reads with the same words.
  const allMetadata = useMemo(
    () => catalogMetadata.map((p) => ({ ...p, models: selectPickableModels(p.models) })),
    [catalogMetadata]
  );

  // 确保 ProviderStore 已初始化（解决聊天界面首次不显示模型的问题）
  const providerStoreInit = useProviderStore((s)=>s.init);
  // "still loading" and "loaded with nothing enabled" look the same in the list and mean
  // opposite things to the user, so the chooser is told which one it is looking at.
  const providersLoading = useProviderStore((s)=>s.isLoading);
  useEffect(()=>{ 
    // 只在组件首次挂载时初始化，避免重复初始化
    const initProviderStore = async () => {
      try {
        await providerStoreInit();
      } catch (error) {
        console.warn('[useModelSelection] ProviderStore初始化失败:', error);
      }
    };
    
    // 检查是否已经初始化过
    const isInitialized = useProviderStore.getState().providers.length > 0;
    if (!isInitialized) {
      console.log('[useModelSelection] 首次初始化ProviderStore');
      initProviderStore();
    } else {
      console.log('[useModelSelection] ProviderStore已初始化，跳过');
    }
  }, []); // 移除providerStoreInit依赖，避免重复执行
  
  const currentConversationId = useChatStore((state) => state.currentConversationId);
  const selectionConversation = useChatStore((state) => {
    const id = state.currentConversationId;
    const conv = id ? state.conversations.find((c:any)=>c.id===id) : null;
    return conv;
  });
  const currentConversationProvider = selectionConversation?.model_provider || null;
  const lastUsedModel = useChatStore((state) => 
    currentConversationId ? state.lastUsedModelPerChat[currentConversationId] : null
  );
  const setLastUsedModelForChat = useChatStore((state) => state.setLastUsedModelForChat);
  // 移除会话内临时 sessionLastSelectedModel 的依赖，统一使用 storage pair
  const updateConversation = useChatStore((state) => state.updateConversation);


  // Initialize LLM (只做一次，metadata 由 Provider 管理统一提供)
  useEffect(() => {
    const init = async () => {
      setLlmInitialized(false);
      try {
        const { initializeLLM, getInterpreter } = await import('@/lib/llm');
        const ok = await initializeLLM();
        setLlmInitialized(ok);
      } catch (e) {
        console.error('[useModelSelection] LLM init failed', e);
        setLlmInitialized(false);
      }
    };
    
    // 检查是否已经初始化过
    const checkInitialization = async () => {
      try {
        const { getInterpreter } = await import('@/lib/llm');
        const isAlreadyInitialized = getInterpreter() !== null;
        if (!isAlreadyInitialized) {
          console.log('[useModelSelection] 首次初始化LLM系统');
          init();
        } else {
          console.log('[useModelSelection] LLM系统已初始化，跳过');
          setLlmInitialized(true);
        }
      } catch (e) {
        console.log('[useModelSelection] 检查初始化状态失败，执行初始化');
        init();
      }
    };
    
    checkInitialization();
  }, []); // 只在组件首次挂载时执行

  // Which conversation the current selection belongs to. A switch re-decides when
  // the owner is stale, even over a valid pick: validity is about the catalog, not
  // about this conversation, and leaning on it would pin every new conversation
  // to whatever the previous one happened to leave selected. A pick inside a
  // conversation owns the selection for it, so the guard below keeps the pick.
  const [selectionOwner, setSelectionOwner] = useState<string | null>(null);
  // The pick as of the latest render, read at write time: a pick landing while the
  // ladder's reads are in flight must not be overwritten by the target the reads
  // started from.
  const selectedModelIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedModelIdRef.current = selectedModelId;
  }, [selectedModelId]);

  // Select initial model (防止重复切换)
  useEffect(() => {
    if (!llmInitialized || allMetadata.length === 0) return;

    // 选择属于别的会话（或还没有）时重评；属于本会话且有效时，是用户的选择，不重评。
    if (
      selectionOwner === currentConversationId &&
      selectedModelId &&
      isModelValid(selectedModelId, allMetadata)
    ) {
      return;
    }

    let cancelled = false;
    const selectInitialModel = async () => {
      let targetModelId: string | null = null;
      let targetProviderName: string | null = null;
      let modelSource = 'None';
      const currentChatId = currentConversationId;

      // 1-3) 会话级选择、显式默认、全局最近选择，一次读齐：三读各自 await 一串
      // 微任务会让评估慢出调用方等待的预算，合成一次 import + Promise.all。
      // 每读自带 catch：一路存储坏了不该拖垮其余两路已经答出的选择。
      let convSel: { provider: string; modelId: string } | null = null;
      let def: { provider: string; modelId: string } | null = null;
      let pair: { provider: string; modelId: string } | null = null;
      try {
        const { specializedStorage } = await import('@/lib/storage');
        [convSel, def, pair] = await Promise.all([
          currentChatId
            ? specializedStorage.models
                .getConversationSelectedModel(currentChatId)
                .catch(() => null)
            : Promise.resolve(null),
          specializedStorage.models.getDefaultModelPair().catch(() => null),
          specializedStorage.models.getLastSelectedModelPair().catch(() => null),
        ]);
      } catch (_) {}

      if (cancelled) return;
      // 1) 会话级持久化选择
      if (convSel?.modelId && isModelValid(convSel.modelId, allMetadata, convSel.provider)) {
        targetModelId = convSel.modelId;
        targetProviderName = convSel.provider || null;
        modelSource = 'Conversation Selected';
      }

      // A stored conversation predates the per-chat picker key on some installs.
      const saved = selectionConversation?.model_id;
      if (!targetModelId && saved && isModelValid(saved, allMetadata, currentConversationProvider)) {
        targetModelId = saved;
        targetProviderName = currentConversationProvider;
        modelSource = 'Conversation Model';
      }

      // 2) 显式默认模型（下拉里的「设为默认」）。现读存储：默认是在别的组件里
      // 设的，挂载时的快照会让新会话停在一个过期的模型上。
      if (!targetModelId && def?.modelId && isModelValid(def.modelId, allMetadata, def.provider)) {
        targetModelId = def.modelId;
        targetProviderName = def.provider || null;
        modelSource = 'Default Model';
      }

      // 3) 全局最近选择（pair）：设为默认 在它上面，它在新会话默认之下。
      if (!targetModelId && pair?.modelId && isModelValid(pair.modelId, allMetadata, pair.provider)) {
        targetModelId = pair.modelId;
        modelSource = 'Global Last Pair';
        if (pair.provider) targetProviderName = pair.provider;
      }

      // 4) 会话最近使用
      if (!targetModelId && currentChatId && lastUsedModel && isModelValid(lastUsedModel, allMetadata, currentConversationProvider)) {
        targetModelId = lastUsedModel;
        targetProviderName = currentConversationProvider;
        modelSource = 'Last Used (Conversation)';
      } else if (!targetModelId && currentChatId && lastUsedModel) {
        // 上面没有 rung 答出、且这条确实过期了，才是警告和清理的时机；
        // 高层 rung 已经答出时这里 fire 会误报「过期」并清掉仍有效的记录。
        console.warn(`[Model Selection] Last used model '${lastUsedModel}' for chat ${currentChatId} is no longer valid.`);
        setLastUsedModelForChat(currentChatId, '');
      }

      // 5) 默认第一个可用模型
      if (!targetModelId) {
        // A provider that is visible with nothing enabled holds no model to fall back
        // on, so the ladder takes the first enabled row anywhere in the list.
        const fallbackProvider = allMetadata.find((p) => p.models.length > 0);
        if (fallbackProvider) {
          targetModelId = fallbackProvider.models[0].name;
          modelSource = 'First Available';
          targetProviderName = fallbackProvider.name;
        } else {
          console.warn('[Model Selection] No models available in metadata.');
        }
      }

      console.log(`[Model Selection] Initial model set to: ${targetModelId || 'None'} (Source: ${modelSource})`);
      if (targetModelId && targetModelId !== selectedModelIdRef.current) {
        setSelectedModelId(targetModelId);
      }
      setSelectionOwner(currentConversationId);
      if (targetProviderName) {
        setCurrentProviderName(targetProviderName);
      } else if (targetModelId) {
        // 兜底：从 metadata 中找第一个包含该模型的 provider（仅首次初始化时用）
        const p = allMetadata.find(p => p.models.some((m: any) => m.name === targetModelId));
        if (p) setCurrentProviderName(p.name);
      }
    };

    selectInitialModel();
    return () => { cancelled = true; };
  }, [llmInitialized, allMetadata, currentConversationId, lastUsedModel, setLastUsedModelForChat, selectedModelId, selectionOwner]);

  // 当仅变更 selectedModelId 而 provider 未显式设置时，尽量保持现有 provider
  useEffect(() => {
    if (!selectedModelId || allMetadata.length === 0) return;
    if (currentProviderName) return; // 已有明确 provider，不覆盖
    let provider;
    if (persistentLastPair && persistentLastPair.modelId === selectedModelId) {
      provider = allMetadata.find(p => p.name === persistentLastPair.provider && p.models.some((m: any) => m.name === selectedModelId));
    }
    if (!provider) {
      provider = allMetadata.find(p => p.models.some((m: any) => m.name === selectedModelId));
    }
    if (provider) setCurrentProviderName(provider.name);
  }, [selectedModelId, allMetadata, persistentLastPair]);

  // 初始化时读取持久化的 {provider, modelId}
  useEffect(() => {
    (async () => {
      try {
        const { specializedStorage } = await import('@/lib/storage');
        // —— 迁移逻辑：如果历史 recentModels 是 string[]，转换为 pair[] ——
        try {
          const legacy = await specializedStorage.models.getRecentModels();
          if (Array.isArray(legacy) && legacy.length > 0 && typeof legacy[0] === 'string') {
            const legacyIds = legacy as unknown as string[];
            const pairs: Array<{provider: string; modelId: string}> = [];
            // 尽最大努力：按当前元数据反查第一个包含该模型的 provider
            legacyIds.forEach((mid) => {
              const p = allMetadata.find(pp => pp.models.some((m:any)=>m.name===mid));
              if (p) pairs.push({ provider: p.name, modelId: mid });
            });
            await specializedStorage.models.setRecentModels(pairs);
          }
        } catch (_) {}

        const pair = await specializedStorage.models.getLastSelectedModelPair();
        if (pair && pair.modelId) {
          // The selection itself is the ladder's call, not this read's: seeding it
          // here would put the last pick above 设为默认 and above the conversation's
          // own saved choice, behind a validity guard the ladder can never pass.
          setPersistentLastPair(pair);
        }
      } catch (_) {}
      // 无论是否读到，都视为已完成初始化
      setStorageInitialized(true);
    })();
  }, [allMetadata]);

  // 每次 selectedModelId 变化时写入缓存（仅写 pair）
  // 注意：不要把 persistentLastPair 放进依赖里，否则 setPersistentLastPair 会导致无限循环写入
  useEffect(() => {
    // 1) 需要一个明确的 selectedModelId
    if (!selectedModelId) return;
    // 2) 避免在读取存储但 provider 还未确定时被覆盖
    if (!storageInitialized) return;

    (async () => {
      try {
        const { specializedStorage } = await import('@/lib/storage');

        // 优先使用当前上下文中的 provider
        let providerName: string | undefined;
        if (currentProviderName && isModelValid(selectedModelId, allMetadata, currentProviderName)) {
          providerName = currentProviderName;
        } else if (persistentLastPair && persistentLastPair.modelId === selectedModelId) {
          // 其次使用持久化的 provider（若匹配当前模型）
          const ok = isModelValid(selectedModelId, allMetadata, persistentLastPair.provider);
          providerName = ok ? persistentLastPair.provider : undefined;
        }

        // 兜底：从元数据中找到第一个包含该模型的 provider（仅在以上两者都缺失时）
        if (!providerName) {
          providerName = allMetadata.find(p => p.models.some((m: any) => m.name === selectedModelId))?.name;
        }

        if (providerName) {
          await specializedStorage.models.setLastSelectedModelPair(providerName, selectedModelId);
          // 仅在值真的变化时才更新，避免无意义的 re-render
          setPersistentLastPair((prev) => {
            if (prev && prev.provider === providerName && prev.modelId === selectedModelId) {
              return prev;
            }
            return { provider: providerName, modelId: selectedModelId };
          });
        }
      } catch (_) {}
    })();
  }, [selectedModelId, allMetadata, currentProviderName, storageInitialized]);

  // Handle model change
  const handleModelChange = useCallback((value: string) => {
    let providerName: string | undefined;
    let newModelId = value;
    if (value.includes('::')) {
      const parts = value.split('::');
      if (parts.length === 2) {
        providerName = parts[0];
        newModelId = parts[1];
      }
    }

    setSelectedModelId(newModelId);
    setSelectionOwner(currentConversationId);
    if (providerName) setCurrentProviderName(providerName);

    // 精确定位 provider：优先使用传入的 providerName
    const provider = providerName
      ? allMetadata.find(p => p.name === providerName && p.models.some((m: any) => m.name === newModelId))
      : allMetadata.find(p => p.models.some((m: any) => m.name === newModelId));

    if (currentConversationId) {
      updateConversation(currentConversationId, {
        model_id: newModelId,
        model_provider: provider ? provider.name : undefined,
        model_full_id: provider ? `${provider.name}/${newModelId}` : newModelId,
      });
    }

    if (provider) {
      (async () => {
        try {
          const { specializedStorage } = await import('@/lib/storage');
          if (currentConversationId) {
            await specializedStorage.models.setConversationSelectedModel(currentConversationId, provider.name, newModelId);
          }
          await specializedStorage.models.setLastSelectedModelPair(provider.name, newModelId);
          setPersistentLastPair({ provider: provider.name, modelId: newModelId });
        } catch (_) {}
      })();
    } else {
      console.warn(`[Model Change] Provider not found for newly selected model ${newModelId}. Session model reset.`);
    }
  }, [allMetadata, currentConversationId, updateConversation]);

  return {
    llmInitialized,
    allMetadata,
    catalogMetadata,
    selectedModelId,
    currentProviderName,
    handleModelChange,
    modelsLoading: !llmInitialized || providersLoading,
  };
}; 