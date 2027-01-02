import type { ReactNode } from 'react';
import {
  ChevronDown,
  PenLine,
  Camera,
  FileText,
  FolderOpen,
  Image,
  Images,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { translate } from '@/i18n';
import type { TranslationKey } from '@/i18n/types';
import { useLocaleStore } from '@/store/localeStore';
import {
  photoBatchCountLabel,
  type AndroidAttachmentSelections,
} from './androidAttachmentSelection';

/** 44px: every pick, forget and grant control in the sheet is a real touch target. */
const TARGET = 'min-h-11';
const FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400/70';
/** The authorized-folder controls are real targets, not inline text. */
const ROOT_BUTTON =
  'min-h-11 shrink-0 rounded-lg border border-slate-200 px-2 text-xs text-slate-600 active:scale-[0.98] disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 ' +
  FOCUS;
const ROOT_BUTTON_ON = 'border-amber-500/60 text-amber-600 dark:text-amber-400';

/** One of the first photo actions: a compact tile in a side-by-side row. */
function PhotoTile({
  icon,
  title,
  description,
  selected = false,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        TARGET,
        'flex flex-col items-center justify-center gap-1 rounded-lg border px-1 py-1.5 text-center transition-colors',
        FOCUS,
        selected
          ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300'
          : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-100/80 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-700/50',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-700',
          selected && 'bg-blue-100 dark:bg-blue-800/50',
        )}
      >
        {icon}
      </span>
      <span className="w-full min-w-0 text-xs font-medium leading-tight break-words">
        {title}
      </span>
      {description && (
        <span className="w-full min-w-0 text-[11px] leading-tight break-words text-slate-500 dark:text-slate-400">
          {description}
        </span>
      )}
    </button>
  );
}

/** A folder/document/forget row: icon, wrapping label and subtitle on one 44px target. */
function CompactRow({
  icon,
  title,
  description,
  selected = false,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        TARGET,
        'flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors',
        FOCUS,
        selected
          ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
          : 'text-slate-800 hover:bg-slate-100/80 dark:text-slate-200 dark:hover:bg-slate-700/50',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-700',
          selected && 'bg-blue-100 dark:bg-blue-800/50',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug break-words">
          {title}
        </span>
        {description && (
          <span className="block text-[11px] leading-snug break-words text-slate-500 dark:text-slate-400">
            {description}
          </span>
        )}
      </span>
    </button>
  );
}

/** The document picker, when this build has one, as the sheet's last picker row. */
export interface AndroidDocumentRow {
  label: string;
  description?: string;
  attached: boolean;
  onPick: () => void;
}

/**
 * The ways to attach Android material to a chat, plus the forget actions for what is
 * already picked. Every entry here works on the phone; the desktop-only entries (skills,
 * prompts, workspace mentions, knowledge bases) are not part of this sheet at all.
 */
export function AndroidAttachmentActions({
  selections,
  document,
  photoActionsDisabled,
  onCapturePhoto,
  onPickPhoto,
  onAction,
}: {
  selections: AndroidAttachmentSelections;
  document?: AndroidDocumentRow;
  photoActionsDisabled?: boolean;
  onCapturePhoto?: () => void;
  onPickPhoto: () => void;
  onAction: (action: () => void) => void;
}) {
  const locale = useLocaleStore((state) => state.locale);
  const t = (key: TranslationKey) => translate(locale, key);
  const { photoBatch, directory } = selections;
  const photoCount = photoBatch.count;
  const folderName = directory.folderName;
  // A revoked grant has no name left but can still be forgotten, exactly like the old row.
  const folderHasSelection = folderName !== null || directory.revoked;
  const photoBusy = Boolean(photoActionsDisabled || photoBatch.working);
  // The native batch and folder selections are keyed by conversation id, so without one
  // their rows cannot run: keep them visible, but really disabled, with one note saying why.
  const conversationReady = selections.conversationReady;

  return (
    <>
      <div
        className={
          onCapturePhoto
            ? 'grid grid-cols-3 gap-1.5'
            : 'grid grid-cols-2 gap-1.5'
        }
      >
        {onCapturePhoto && (
          <PhotoTile
            icon={<Camera className="size-4 text-pink-500" />}
            title={t('androidPhoto.capture')}
            disabled={photoBusy}
            onClick={() => onAction(onCapturePhoto)}
          />
        )}
        <PhotoTile
          icon={<Image className="size-4 text-pink-500" />}
          title={t('androidPhoto.pick')}
          disabled={photoBusy}
          onClick={() => onAction(onPickPhoto)}
        />
        <PhotoTile
          icon={<Images className="size-4 text-pink-500" />}
          title={t('androidPhotos.batchPick')}
          description={
            photoCount === null
              ? undefined
              : photoBatchCountLabel(photoCount, t)
          }
          selected={photoCount !== null}
          disabled={photoBusy || !conversationReady}
          onClick={() => onAction(selections.pickPhotoBatch)}
        />
      </div>
      <div className="mt-1.5 flex flex-col gap-1">
        <CompactRow
          icon={<FolderOpen className="size-4 text-amber-500" />}
          title={t('androidDirectory.choose')}
          description={
            folderName ??
            (directory.revoked ? t('androidDirectory.revoked') : undefined)
          }
          selected={folderName !== null}
          disabled={directory.working || !conversationReady}
          onClick={() => onAction(selections.pickDirectory)}
        />
        {document && (
          <CompactRow
            icon={
              <FileText
                className={cn(
                  'size-4',
                  document.attached ? 'text-amber-500' : 'text-amber-400',
                )}
              />
            }
            title={document.label}
            description={document.description}
            selected={document.attached}
            disabled={document.attached}
            onClick={() => onAction(document.onPick)}
          />
        )}
      </div>
      {!conversationReady && (
        <p className="px-2 pt-2 text-[11px] leading-snug text-muted-foreground">
          {t('androidAttachmentSheet.needChat')}
        </p>
      )}
      {(photoCount !== null || folderHasSelection) && (
        <div
          className={cn(
            'mt-2 border-t border-slate-100 pt-2 dark:border-slate-700/50',
            photoCount !== null && folderHasSelection
              ? 'grid grid-cols-2 gap-1.5'
              : 'flex flex-col gap-1',
          )}
        >
          {photoCount !== null && (
            <CompactRow
              icon={<X className="size-4 text-slate-500 dark:text-slate-400" />}
              title={t('androidPhotos.forget')}
              disabled={photoBatch.working}
              onClick={() => onAction(selections.forgetPhotoBatch)}
            />
          )}
          {folderHasSelection && (
            <CompactRow
              icon={<X className="size-4 text-slate-500 dark:text-slate-400" />}
              title={t('androidDirectory.forget')}
              disabled={directory.working}
              onClick={() => onAction(selections.forgetDirectory)}
            />
          )}
        </div>
      )}
      {selections.roots.length > 0 && (
        <div className="mt-2 border-t border-slate-100 pb-1 pt-1 dark:border-slate-700/50">
          <h3 className="px-2 pt-2 text-xs font-medium text-muted-foreground">
            {t('androidDirectory.rootsTitle')}
          </h3>
          {selections.roots.map((root) => (
            <div
              key={root.uri}
              className="flex min-h-11 flex-wrap items-center gap-2 px-2 py-1.5"
            >
              <FolderOpen
                aria-hidden="true"
                className="size-4 shrink-0 text-amber-500"
              />
              <span className="min-w-0 grow basis-20 break-words text-sm">
                {root.name}
                {!root.writable && (
                  <span className="ms-2 text-[11px] text-muted-foreground">
                    {t('androidDirectory.readOnly')}
                  </span>
                )}
              </span>
              {!root.writable && (
                <button
                  type="button"
                  disabled={selections.rootsWorking}
                  onClick={() => {
                    void selections
                      .authorizeRootWrite(root.uri)
                      .then((result) => {
                        if (result === 'ready') return;
                        toast.error(
                          t(
                            result === 'different'
                              ? 'androidDirectory.writeDifferent'
                              : result === 'refused'
                                ? 'androidDirectory.writeRefused'
                                : 'androidDirectory.writeFailed',
                          ),
                        );
                      });
                  }}
                  className={ROOT_BUTTON}
                >
                  <PenLine
                    aria-hidden="true"
                    className="me-1 inline size-3.5"
                  />
                  {t('androidDirectory.authorizeWrite')}
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={root.agentEnabled}
                disabled={selections.rootsWorking}
                onClick={() =>
                  selections.toggleRootAgent(root.uri, !root.agentEnabled)
                }
                className={cn(ROOT_BUTTON, root.agentEnabled && ROOT_BUTTON_ON)}
              >
                {t('androidDirectory.agentUse')}
              </button>
              <button
                type="button"
                disabled={selections.rootsWorking}
                onClick={() => selections.revokeRoot(root.uri)}
                className={ROOT_BUTTON}
              >
                {t('androidDirectory.revokeRoot')}
              </button>
            </div>
          ))}
          <p className="px-2 py-2 text-[11px] leading-snug text-muted-foreground">
            {t('androidDirectory.rootsHint')}
          </p>
        </div>
      )}
    </>
  );
}

/** Shown in the sheet only: nothing here is permanent body text in the chat. */
export function AndroidAttachmentDisclosures() {
  const locale = useLocaleStore((state) => state.locale);
  const t = (key: TranslationKey) => translate(locale, key);
  return (
    <details className="group mt-2 border-t border-slate-100 px-2 pt-1 text-[11px] leading-snug text-muted-foreground dark:border-slate-700/50">
      <summary
        className={cn(
          TARGET,
          'flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-slate-600 marker:hidden dark:text-slate-300',
          FOCUS,
        )}
      >
        {t('androidAttachments.privacySummary')}
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 group-open:rotate-180"
        />
      </summary>
      <p className="mt-1">{t('androidPhotos.disclosure')}</p>
      <p className="mt-1">{t('androidDirectory.disclosure')}</p>
    </details>
  );
}
