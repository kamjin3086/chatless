import type {
  AndroidPhotoBatchInventory,
  AndroidPhotoBatchOmission,
} from './androidPhotoBatch';

/** Reported groups stay readable in chat even if a selection is larger. */
export const ANDROID_PHOTO_BATCH_LIMIT = 20;

// Android vendors name screenshots differently, and the user may pick any of
// them. A bare "screen" is ordinary photo naming, so it is not a signal.
const SCREENSHOT_NAME =
  /(?:^|[^a-z])(?:screenshot|screen[ _-]?shot|screen[ _-]?capture)|截屏|截图|截圖|スクリーンショット|스크린샷|bildschirmfoto/i;

// The Android photo picker may hand out numeric-only aliases instead of the
// original file names, so a numeric stem carries no screenshot signal either
// way; it is reported as a limitation rather than guessed.
const NUMERIC_ONLY_FILE_NAME = /^\d+(?:\.[A-Za-z0-9]+)?$/;

export type AndroidPhotoSignal = 'duplicate' | 'screenshot';

/**
 * What the model gets per photo: the handle, the name and the byte count the inventory
 * read. The digest that decided the grouping stays in the app - it is the only thing
 * here that would let a provider compare photos across selections.
 */
export type AndroidPhotoGroupItem = {
  handle: string;
  name: string;
  sizeBytes: number | null;
};

export type AndroidPhotoSignalGroup = {
  signal: AndroidPhotoSignal;
  label: string;
  items: AndroidPhotoGroupItem[];
};

export type AndroidPhotoGrouping = {
  count: number;
  groups: AndroidPhotoSignalGroup[];
  ungrouped: AndroidPhotoGroupItem[];
  omissions: AndroidPhotoBatchOmission[];
  /** Set only when a reported photo has a numeric-only file name; absent otherwise. */
  screenshotNameLimitation?: string;
};

type ReadyBatch = Extract<AndroidPhotoBatchInventory, { status: 'ready' }>;

function groupItem(item: ReadyBatch['items'][number]): AndroidPhotoGroupItem {
  return { handle: item.handle, name: item.name, sizeBytes: item.sizeBytes };
}

function numericNameLimitation(count: number): string {
  const verb = count === 1 ? 'has' : 'have';
  return `${count} of the reported photos ${verb} a numeric-only file name. The Android photo picker may replace file names with numeric aliases, so the screenshot status of those names is unknown.`;
}

/**
 * Local grouping for the photos the user selected in this chat. Identical
 * content is the only duplicate claim made; a file name is the only screenshot
 * claim made. Everything else is reported as ungrouped or as an omission.
 */
export function groupAndroidPhotoBatch(
  batch: ReadyBatch,
): AndroidPhotoGrouping {
  const items = batch.items.slice(0, ANDROID_PHOTO_BATCH_LIMIT);
  const omissions: AndroidPhotoBatchOmission[] = [...batch.omissions];
  if (batch.items.length > items.length) {
    omissions.push({ reason: 'item_limit' });
  }

  const byDigest = new Map<string, AndroidPhotoGroupItem[]>();
  const screenshots: AndroidPhotoGroupItem[] = [];
  for (const item of items) {
    if (item.contentDigest) {
      const group = byDigest.get(item.contentDigest);
      if (group) group.push(groupItem(item));
      else byDigest.set(item.contentDigest, [groupItem(item)]);
    } else {
      omissions.push({ reason: 'duplicate_check_skipped', name: item.name });
    }
    if (SCREENSHOT_NAME.test(item.name)) screenshots.push(groupItem(item));
  }

  const duplicates = [...byDigest.values()].filter((group) => group.length > 1);
  const groups: AndroidPhotoSignalGroup[] = [
    ...duplicates.map((group) => ({
      signal: 'duplicate' as const,
      label: 'Identical content',
      items: group,
    })),
    ...(screenshots.length
      ? [
          {
            signal: 'screenshot' as const,
            label: 'Screenshot-like file name',
            items: screenshots,
          },
        ]
      : []),
  ];

  const groupedHandles = new Set(
    groups.flatMap((group) => group.items.map((item) => item.handle)),
  );
  const numericOnlyNames = items.filter((item) =>
    NUMERIC_ONLY_FILE_NAME.test(item.name),
  ).length;
  return {
    count: batch.count,
    groups,
    ungrouped: items
      .filter((item) => !groupedHandles.has(item.handle))
      .map(groupItem),
    omissions,
    ...(numericOnlyNames > 0
      ? { screenshotNameLimitation: numericNameLimitation(numericOnlyNames) }
      : {}),
  };
}
