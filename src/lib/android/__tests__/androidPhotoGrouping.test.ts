import { describe, expect, it } from 'vitest';
import type { AndroidPhotoBatchItem } from '../androidPhotoBatch';
import {
  ANDROID_PHOTO_BATCH_LIMIT,
  groupAndroidPhotoBatch,
} from '../androidPhotoGrouping';

function photo(
  handle: string,
  name: string,
  contentDigest: string | null = `digest-${handle}`,
  sizeBytes: number | null = 2400,
): AndroidPhotoBatchItem {
  return {
    handle,
    name,
    mimeType: 'image/jpeg',
    sizeBytes,
    contentDigest,
  };
}

function batch(items: AndroidPhotoBatchItem[]) {
  return {
    status: 'ready' as const,
    count: items.length,
    items,
    omissions: [],
  };
}

describe('Android photo batch grouping', () => {
  it('groups only photos whose bytes are identical and keeps same-size different photos apart', () => {
    const copy = photo('copy', 'IMG_4021 (1).jpg', 'same-bytes');
    const original = photo('original', 'IMG_4021.jpg', 'same-bytes');
    const other = photo('other', 'IMG_4022.jpg', 'different-bytes');
    expect(
      groupAndroidPhotoBatch(batch([original, other, copy])),
    ).toMatchObject({
      count: 3,
      groups: [
        {
          signal: 'duplicate',
          items: [
            { handle: 'original', name: 'IMG_4021.jpg' },
            { handle: 'copy', name: 'IMG_4021 (1).jpg' },
          ],
        },
      ],
      ungrouped: [{ handle: 'other', name: 'IMG_4022.jpg' }],
      omissions: [],
    });
  });

  it('recognises screenshot file names from Android vendors without matching ordinary names', () => {
    const screenshots = [
      photo('pixel', 'Screenshot_20260101-120000.png'),
      photo('samsung', 'Screenshot_20260101-120000_Chrome.jpg'),
      photo('copy', 'Screenshot (1).png'),
      photo('xiaomi', '截屏_2026-01-01-12-00-00.png'),
      photo('jp', 'スクリーンショット_2026.png'),
    ];
    const ordinary = [
      photo('camera', 'IMG_20260101_120000.jpg'),
      photo('design', 'my-screen-design.png'),
      photo('holiday', 'Holiday.png'),
    ];
    const grouping = groupAndroidPhotoBatch(
      batch([...screenshots, ...ordinary]),
    );
    expect(
      grouping.groups.map(({ signal, items }) => ({
        signal,
        handles: items.map((item) => item.handle),
      })),
    ).toEqual([
      {
        signal: 'screenshot',
        handles: ['pixel', 'samsung', 'copy', 'xiaomi', 'jp'],
      },
    ]);
    expect(grouping.ungrouped.map((item) => item.handle)).toEqual([
      'camera',
      'design',
      'holiday',
    ]);
    expect(grouping).not.toHaveProperty('screenshotNameLimitation');
  });

  it('reports each photo’s size alongside its name, and never its digest', () => {
    const grouping = groupAndroidPhotoBatch(
      batch([
        photo('original', 'IMG_4021.jpg', 'same-bytes', 3_200_000),
        photo('copy', 'IMG_4021 (1).jpg', 'same-bytes', 3_200_000),
        photo('other', 'IMG_4022.jpg', 'different-bytes', 512),
        photo('unread', 'IMG_5000.jpg', null, null),
      ]),
    );

    expect(grouping.groups[0].items).toEqual([
      { handle: 'original', name: 'IMG_4021.jpg', sizeBytes: 3_200_000 },
      { handle: 'copy', name: 'IMG_4021 (1).jpg', sizeBytes: 3_200_000 },
    ]);
    expect(grouping.ungrouped).toEqual([
      { handle: 'other', name: 'IMG_4022.jpg', sizeBytes: 512 },
      { handle: 'unread', name: 'IMG_5000.jpg', sizeBytes: null },
    ]);
    expect(JSON.stringify(grouping)).not.toContain('same-bytes');
    expect(JSON.stringify(grouping)).not.toContain('different-bytes');
  });

  it('states what it could not compare instead of guessing duplicates', () => {
    const unread = photo('unread', 'IMG_5000.jpg', null);
    const grouping = groupAndroidPhotoBatch({
      ...batch([unread]),
      count: 3,
      omissions: [{ reason: 'unreadable' }],
    });
    expect(grouping.groups).toEqual([]);
    expect(grouping.ungrouped).toEqual([
      { handle: 'unread', name: 'IMG_5000.jpg', sizeBytes: 2400 },
    ]);
    expect(grouping.omissions).toEqual([
      { reason: 'unreadable' },
      { reason: 'duplicate_check_skipped', name: 'IMG_5000.jpg' },
    ]);
  });

  it('keeps recognising localized screenshot names and flags numeric-only names as possible picker aliases', () => {
    const grouping = groupAndroidPhotoBatch(
      batch([
        photo('german', 'Bildschirmfoto_2024-06-01_120000.jpg'),
        photo('alias', '1000000039.jpg'),
        photo('camera', 'IMG_20260101_120000.jpg'),
      ]),
    );
    expect(
      grouping.groups.map(({ signal, items }) => ({
        signal,
        handles: items.map((item) => item.handle),
      })),
    ).toEqual([{ signal: 'screenshot', handles: ['german'] }]);
    expect(grouping.ungrouped.map((item) => item.handle)).toEqual([
      'alias',
      'camera',
    ]);
    expect(grouping.screenshotNameLimitation).toBe(
      '1 of the reported photos has a numeric-only file name. The Android photo picker may replace file names with numeric aliases, so the screenshot status of those names is unknown.',
    );
  });

  it('still groups byte-identical numeric-named photos and counts them in the limitation', () => {
    const grouping = groupAndroidPhotoBatch(
      batch([
        photo('alias-a', '1000000041.jpg', 'same-bytes'),
        photo('alias-b', '1000000042.jpg', 'same-bytes'),
        photo('camera', 'IMG_4022.jpg', 'different-bytes'),
      ]),
    );
    expect(grouping.groups[0]).toMatchObject({
      signal: 'duplicate',
      items: [
        { handle: 'alias-a', name: '1000000041.jpg' },
        { handle: 'alias-b', name: '1000000042.jpg' },
      ],
    });
    expect(grouping.screenshotNameLimitation).toContain(
      '2 of the reported photos have a numeric-only file name',
    );
  });

  it('stays silent about the limitation when no reported name is numeric-only', () => {
    const grouping = groupAndroidPhotoBatch(
      batch([
        photo('camera', 'IMG_20260101_120000.jpg'),
        photo('screenshot', 'Screenshot_20260101-120000.png'),
        photo('doc', 'report.pdf'),
      ]),
    );
    expect(grouping).not.toHaveProperty('screenshotNameLimitation');
  });

  it('counts only reported items, never numeric names truncated by the batch limit', () => {
    const ordinary = Array.from({ length: ANDROID_PHOTO_BATCH_LIMIT }, (_, i) =>
      photo(`photo-${i}`, `IMG_${i}.jpg`),
    );
    const beyond = [
      photo('alias-1', '1000000039.jpg'),
      photo('alias-2', '1000000040.jpg'),
    ];
    const truncated = groupAndroidPhotoBatch(batch([...ordinary, ...beyond]));
    expect(truncated.omissions).toEqual([{ reason: 'item_limit' }]);
    expect(truncated).not.toHaveProperty('screenshotNameLimitation');

    const aliasFirst = groupAndroidPhotoBatch(
      batch([
        photo('alias-0', '1000000039.jpg'),
        ...ordinary.slice(0, ANDROID_PHOTO_BATCH_LIMIT - 1),
        ...beyond,
      ]),
    );
    expect(aliasFirst.omissions).toEqual([{ reason: 'item_limit' }]);
    expect(aliasFirst.screenshotNameLimitation).toContain(
      '1 of the reported photos has a numeric-only file name',
    );
  });

  it('bounds the reported batch and says it truncated a larger selection', () => {
    const items = Array.from(
      { length: ANDROID_PHOTO_BATCH_LIMIT + 2 },
      (_, i) => photo(`photo-${i}`, `IMG_${i}.jpg`),
    );
    const grouping = groupAndroidPhotoBatch(batch(items));
    expect(grouping.count).toBe(ANDROID_PHOTO_BATCH_LIMIT + 2);
    expect(grouping.ungrouped).toHaveLength(ANDROID_PHOTO_BATCH_LIMIT);
    expect(grouping.omissions).toEqual([{ reason: 'item_limit' }]);
  });
});
