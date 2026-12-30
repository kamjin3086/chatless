import { createContext, useContext, useEffect, useRef, useState } from 'react';

export const ANDROID_BACK_EVENT = 'chatless:android-back';

type ChatSurface = 'conversations' | 'chat';

/**
 * What the settings surface shows. `models` is the provider and model list that used to own the
 * whole screen; `skills` is what the model reads as its own instructions; `agentRun` is the
 * run settings (execution, retries, timeouts, compaction and logs) shared with the desktop
 * settings; `webSearch` holds search-provider configuration; `about` holds app/update info.
 */
export type AndroidSettingsSection =
  | 'models'
  | 'webSearch'
  | 'skills'
  | 'agentRun'
  | 'about';

export type AndroidChatView =
  | { surface: ChatSurface }
  | {
      surface: 'settings';
      /** The section the reader left it on, so the gear does not send them back to the start. */
      section: AndroidSettingsSection;
      from: ChatSurface;
      addProvider: boolean;
    };

function previousView(view: AndroidChatView): AndroidChatView {
  if (view.surface === 'settings') return { surface: view.from };
  // The list is a drawer over the chat now, so back puts the drawer away instead of treating the
  // chat as a page to flee; from the chat itself there is nothing left to close, and the system
  // keeps the key.
  if (view.surface === 'conversations') return { surface: 'chat' };
  return view;
}

export function handleAndroidBack(
  event: Event,
  dispatchEscape: () => boolean,
  view: AndroidChatView,
) {
  // Radix prevents the Escape default when the active dialog or menu consumes it.
  if (!dispatchEscape()) {
    event.preventDefault();
    return view;
  }
  const previous = previousView(view);
  if (previous !== view) event.preventDefault();
  return previous;
}

interface AndroidChatNavigation {
  showConversations: () => void;
  openModelSettings: (addProvider?: boolean) => void;
  /** Open settings; no section means the one the reader was last looking at. */
  openSettings: (
    section?: AndroidSettingsSection,
    addProvider?: boolean,
  ) => void;
}

export const AndroidChatNavigationContext =
  createContext<AndroidChatNavigation | null>(null);

export function useAndroidChatNavigation() {
  return useContext(AndroidChatNavigationContext);
}

export function useAndroidChatSurfaces(android: boolean) {
  const [view, setView] = useState<AndroidChatView>({
    // A phone opens on the conversation you were last in. The list is a drawer you pull out on
    // purpose, not a wall between you and the chat you came back to read.
    surface: 'chat',
  });
  const showConversations = () => setView({ surface: 'conversations' });
  const showChat = () => setView({ surface: 'chat' });
  // The gear is one door, so it remembers which room you were in: opening settings after
  // looking at skills should not drop you back on the model list.
  const lastSection = useRef<AndroidSettingsSection>('models');
  const openSettings = (
    section: AndroidSettingsSection = lastSection.current,
    addProvider = false,
  ) => {
    lastSection.current = section;
    setView((previous) => ({
      surface: 'settings',
      section,
      addProvider,
      from: previous.surface === 'settings' ? previous.from : previous.surface,
    }));
  };
  const openModelSettings = (addProvider = false) =>
    openSettings('models', addProvider);
  const showSettingsSection = (section: AndroidSettingsSection) => {
    lastSection.current = section;
    setView((previous) =>
      previous.surface === 'settings' ? { ...previous, section } : previous,
    );
  };

  useEffect(() => {
    if (!android) return;
    const onBack = (event: Event) => {
      const next = handleAndroidBack(
        event,
        () =>
          (document.activeElement ?? document).dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              bubbles: true,
              cancelable: true,
            }),
          ),
        view,
      );
      if (next !== view) setView(next);
    };
    document.addEventListener(ANDROID_BACK_EVENT, onBack);
    return () => document.removeEventListener(ANDROID_BACK_EVENT, onBack);
  }, [android, view]);

  return {
    view,
    showConversations,
    showChat,
    openSettings,
    openModelSettings,
    showSettingsSection,
    closeSettings: () => setView(previousView),
  };
}
