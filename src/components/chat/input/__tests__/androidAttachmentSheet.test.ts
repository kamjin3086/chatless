/**
 * The Android attachment surface: one chip row of state above the composer, and every
 * pick/reselect/forget plus the disclosure sentences inside the attachment sheet.
 */
import React, { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import {
  AndroidAttachmentActions,
  AndroidAttachmentDisclosures,
} from '../AndroidAttachmentActions';
import {
  AndroidAttachmentSheetContent,
  AndroidAttachmentSheetSurface,
} from '../AndroidAttachmentSheet';
import { AndroidAttachmentChips } from '../AndroidAttachmentChips';
import type { AndroidAttachmentSelections } from '../androidAttachmentSelection';
import {
  directoryState,
  photoBatchCountLabel,
  photoBatchState,
} from '../androidAttachmentSelection';

beforeAll(() => vi.stubGlobal('React', React));

const noop = () => {};
const zh = (key: Parameters<typeof translate>[1]) => translate('zh', key);

function selections(
  overrides: Partial<AndroidAttachmentSelections> = {},
): AndroidAttachmentSelections {
  return {
    conversationReady: true,
    photoBatch: { count: null, working: false, failed: false },
    directory: {
      folderName: null,
      working: false,
      failed: false,
      revoked: false,
    },
    pickPhotoBatch: noop,
    forgetPhotoBatch: noop,
    pickDirectory: noop,
    forgetDirectory: noop,
    roots: [],
    rootsWorking: false,
    toggleRootAgent: noop,
    revokeRoot: noop,
    authorizeRootWrite: () => Promise.resolve('ready' as const),
    ...overrides,
  };
}

function render<P>(component: FunctionComponent<P>, props: P): string {
  return renderToStaticMarkup(
    createElement(component as FunctionComponent<object>, props as object),
  );
}

/** The markup of the one <button> that renders `needle`, up to its own closing tag. */
function buttonContaining(html: string, needle: string): string {
  const part = html
    .split('<button')
    .slice(1)
    .find((chunk) => chunk.includes(needle));
  expect(part, `no button renders ${needle}`).toBeDefined();
  return `<button${part!.split('</button>')[0]}`;
}

describe('native answers reaching the attachment surface', () => {
  it('turns a ready batch into the count the chip and the sheet show', () => {
    expect(photoBatchState({ status: 'ready', count: 3 })).toEqual({
      count: 3,
      working: false,
      failed: false,
    });
    expect(photoBatchState({ status: 'unavailable' })).toEqual({
      count: null,
      working: false,
      failed: true,
    });
  });

  it('keeps a revoked folder forgettable', () => {
    expect(directoryState({ status: 'revoked' })).toEqual({
      folderName: null,
      working: false,
      failed: false,
      revoked: true,
    });
    expect(
      directoryState({
        status: 'ready',
        folder: { handle: 'h', name: 'Camera' },
      }),
    ).toEqual({
      folderName: 'Camera',
      working: false,
      failed: false,
      revoked: false,
    });
  });

  it('reads a count as photos in both languages', () => {
    expect(photoBatchCountLabel(3, (key) => translate('zh', key))).toBe(
      '3 张照片',
    );
    expect(photoBatchCountLabel(1, (key) => translate('en', key))).toBe(
      '1 photo',
    );
    expect(photoBatchCountLabel(3, (key) => translate('en', key))).toBe(
      '3 photos',
    );
  });
});

describe('attachment sheet on Android', () => {
  it('offers the four pickers with distinct labels', () => {
    const html = render(AndroidAttachmentActions, {
      selections: selections(),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(html).toContain(zh('androidPhoto.capture'));
    expect(html).toContain(zh('androidPhoto.pick'));
    expect(html).toContain(zh('androidPhotos.batchPick'));
    expect(html).toContain(zh('androidDirectory.choose'));
  });

  it('keeps the disclosure sentences out of the action rows', () => {
    const html = render(AndroidAttachmentActions, {
      selections: selections(),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(html).not.toContain(zh('androidPhotos.disclosure'));
    expect(html).not.toContain(zh('androidDirectory.disclosure'));
  });

  it('states the current batch and folder on their own rows', () => {
    const html = render(AndroidAttachmentActions, {
      selections: selections({
        photoBatch: { count: 3, working: false, failed: false },
        directory: {
          folderName: 'Camera',
          working: false,
          failed: false,
          revoked: false,
        },
      }),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(html).toContain('3 张照片');
    expect(html).toContain('Camera');
    expect(html).toContain(zh('androidPhotos.forget'));
    expect(html).toContain(zh('androidDirectory.forget'));
  });

  it('offers no forget action before anything is picked', () => {
    const html = render(AndroidAttachmentActions, {
      selections: selections(),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(html).not.toContain(zh('androidPhotos.forget'));
    expect(html).not.toContain(zh('androidDirectory.forget'));
  });

  it('keeps the folder forget action when the grant was revoked', () => {
    const html = render(AndroidAttachmentActions, {
      selections: selections({
        directory: {
          folderName: null,
          working: false,
          failed: false,
          revoked: true,
        },
      }),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(html).toContain(zh('androidDirectory.revoked'));
    expect(html).toContain(zh('androidDirectory.forget'));
  });

  it('carries both privacy sentences and 44px rows in the sheet', () => {
    const actions = render(AndroidAttachmentActions, {
      selections: selections(),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(actions).toContain('min-h-11');
    const disclosures = render(AndroidAttachmentDisclosures, {});
    expect(disclosures).toContain(zh('androidPhotos.disclosure'));
    expect(disclosures).toContain(zh('androidDirectory.disclosure'));
  });
});

describe('compact sheet layout', () => {
  function actions(overrides: Partial<AndroidAttachmentSelections> = {}) {
    return render(AndroidAttachmentActions, {
      selections: selections(overrides),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
  }

  it('puts the three photo actions side by side on 44px targets', () => {
    const html = actions();
    expect(html).toContain('grid grid-cols-3');
    for (const key of [
      'androidPhoto.capture',
      'androidPhoto.pick',
      'androidPhotos.batchPick',
    ] as const) {
      expect(buttonContaining(html, zh(key))).toContain('min-h-11');
    }
    expect(html).not.toContain('min-h-12');
  });

  it('keeps folder and forget rows on 44px wrapping targets', () => {
    const html = actions({
      photoBatch: { count: 2, working: false, failed: false },
      directory: {
        folderName: 'Camera',
        working: false,
        failed: false,
        revoked: false,
      },
    });
    expect(buttonContaining(html, zh('androidDirectory.choose'))).toContain(
      'min-h-11',
    );
    expect(buttonContaining(html, zh('androidPhotos.forget'))).toContain(
      'min-h-11',
    );
  });

  it('shows the privacy summary in a native disclosure holding both full notes', () => {
    const html = render(AndroidAttachmentDisclosures, {});
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
    expect(html).toContain(zh('androidAttachments.privacySummary'));
    expect(html).toContain('min-h-11');
    expect(html).toContain(zh('androidPhotos.disclosure'));
    expect(html).toContain(zh('androidDirectory.disclosure'));
  });

  it('wraps authorized-folder controls instead of overflowing', () => {
    const html = actions({
      roots: [
        {
          uri: 'content://root',
          name: 'Documents',
          writable: false,
          agentEnabled: true,
        },
      ],
    });
    expect(html).toContain('flex-wrap');
  });
});

/**
 * The batch and folder selections are keyed by conversation id in the native layer, so
 * with no chat open their rows must say why they cannot run instead of closing as a
 * silent no-op. Single photos are a JS draft and stay available before any chat.
 */
describe('the attachment sheet before a chat exists', () => {
  function actions(overrides: Partial<AndroidAttachmentSelections> = {}) {
    return render(AndroidAttachmentActions, {
      selections: selections(overrides),
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
  }

  it('keeps the batch and folder choices visible as disabled buttons and says why', () => {
    const html = actions({ conversationReady: false });
    // The choices stay visible, so the user sees what exists behind the note.
    expect(html).toContain(zh('androidPhotos.batchPick'));
    expect(html).toContain(zh('androidDirectory.choose'));
    // They are real disabled buttons, not tappable rows that close as a no-op.
    expect(buttonContaining(html, zh('androidPhotos.batchPick'))).toContain(
      'disabled',
    );
    expect(buttonContaining(html, zh('androidDirectory.choose'))).toContain(
      'disabled',
    );
    // One visible note next to them explains how to make them work.
    expect(html).toContain(zh('androidAttachmentSheet.needChat'));
  });

  it('leaves the single-photo rows enabled before a chat exists', () => {
    const html = actions({ conversationReady: false });
    expect(buttonContaining(html, zh('androidPhoto.capture'))).not.toContain(
      'disabled',
    );
    expect(buttonContaining(html, zh('androidPhoto.pick'))).not.toContain(
      'disabled',
    );
  });

  it('shows no note and no disabled picker row once a chat exists', () => {
    const html = actions();
    expect(html).not.toContain(zh('androidAttachmentSheet.needChat'));
    expect(buttonContaining(html, zh('androidPhotos.batchPick'))).not.toContain(
      'disabled',
    );
    expect(buttonContaining(html, zh('androidDirectory.choose'))).not.toContain(
      'disabled',
    );
  });

  it('keeps the busy rules on every row', () => {
    const photoBusy = actions({
      photoBatch: { count: null, working: true, failed: false },
    });
    expect(buttonContaining(photoBusy, zh('androidPhoto.capture'))).toContain(
      'disabled',
    );
    expect(buttonContaining(photoBusy, zh('androidPhoto.pick'))).toContain(
      'disabled',
    );
    expect(
      buttonContaining(photoBusy, zh('androidPhotos.batchPick')),
    ).toContain('disabled');
    expect(
      buttonContaining(photoBusy, zh('androidDirectory.choose')),
    ).not.toContain('disabled');

    // The composer-side busy flag (a reply in flight) still disables the photo rows.
    const disabledByAnswer = render(AndroidAttachmentActions, {
      selections: selections(),
      photoActionsDisabled: true,
      onCapturePhoto: noop,
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
    expect(
      buttonContaining(disabledByAnswer, zh('androidPhoto.capture')),
    ).toContain('disabled');
    expect(
      buttonContaining(disabledByAnswer, zh('androidPhoto.pick')),
    ).toContain('disabled');

    const folderWorking = actions({
      directory: {
        folderName: null,
        working: true,
        failed: false,
        revoked: false,
      },
    });
    expect(
      buttonContaining(folderWorking, zh('androidDirectory.choose')),
    ).toContain('disabled');
    expect(
      buttonContaining(folderWorking, zh('androidPhoto.capture')),
    ).not.toContain('disabled');
  });
});

describe('the Android attachment sheet as one surface', () => {
  const documentRow = {
    label: '附加文档',
    description: '含文字的 PDF 或纯文本（UTF-8）',
    attached: false,
    onPick: noop,
  };

  function renderSheet(overrides: Partial<AndroidAttachmentSelections> = {}) {
    return render(AndroidAttachmentSheetSurface, {
      heading: '附加内容',
      children: createElement(AndroidAttachmentSheetContent, {
        selections: selections(overrides),
        document: documentRow,
        onCapturePhoto: noop,
        onPickPhoto: noop,
        onAction: (action: () => void) => action(),
      }),
    });
  }

  /** Everything the pane shows after its fixed header. Nothing may follow it. */
  function scrollArea(html: string): string {
    const at = html.indexOf('data-slot="android-attachment-sheet-scroll"');
    expect(at).toBeGreaterThan(-1);
    return html.slice(at);
  }

  it('is a bottom-anchored pane of at most 85dvh with rounded top corners', () => {
    const html = renderSheet();
    expect(html).toContain('data-slot="android-attachment-sheet"');
    expect(html).toContain('max-h-[85dvh]');
    expect(html).toContain('rounded-t-2xl');
  });

  it('scrolls its own content and ends with the disclosures inside that scroll area', () => {
    const html = renderSheet();
    const scroll = scrollArea(html);
    expect(scroll).toContain('overflow-y-auto');
    for (const label of [
      zh('androidPhoto.capture'),
      zh('androidPhoto.pick'),
      zh('androidPhotos.batchPick'),
      zh('androidDirectory.choose'),
      documentRow.label,
    ]) {
      expect(scroll).toContain(label);
    }
    // Both sentences live at the end of the sheet's content, not over the composer.
    expect(scroll).toContain(zh('androidPhotos.disclosure'));
    expect(scroll).toContain(zh('androidDirectory.disclosure'));
    expect(scroll.indexOf(zh('androidDirectory.disclosure'))).toBeGreaterThan(
      scroll.indexOf(zh('androidDirectory.choose')),
    );
  });

  it('offers no entry this build cannot run on Android', () => {
    const html = renderSheet();
    expect(html).not.toContain(zh('chatComposer.skills'));
    expect(html).not.toContain(zh('chatComposer.prompts'));
    expect(html).not.toContain(zh('chatComposer.mentions'));
    expect(html).not.toContain('知识库');
  });

  it('gives every row 44px and puts the photo actions side by side', () => {
    const html = renderSheet();
    const rows = html.match(/<button/gu) ?? [];
    expect(rows).toHaveLength(5);
    // One extra min-h-11: the privacy disclosure summary.
    expect(html.match(/min-h-11/gu) ?? []).toHaveLength(rows.length + 1);
    expect(scrollArea(html)).toContain('grid-cols-3');
  });

  it('adds separated forget rows once a batch and a folder are picked', () => {
    const html = renderSheet({
      photoBatch: { count: 3, working: false, failed: false },
      directory: {
        folderName: 'Camera',
        working: false,
        failed: false,
        revoked: false,
      },
    });
    const rows = html.match(/<button/gu) ?? [];
    expect(rows).toHaveLength(7);
    // One extra min-h-11: the privacy disclosure summary.
    expect(html.match(/min-h-11/gu) ?? []).toHaveLength(rows.length + 1);
    expect(scrollArea(html)).toContain(zh('androidPhotos.forget'));
    expect(scrollArea(html)).toContain(zh('androidDirectory.forget'));
  });
});

describe('composer chips on Android', () => {
  it('shows the picked count and folder as chips', () => {
    const html = render(AndroidAttachmentChips, {
      photoBatch: { count: 3, working: false, failed: false },
      directory: {
        folderName: 'Camera',
        working: false,
        failed: false,
        revoked: false,
      },
    });
    expect(html).toContain('3 张照片');
    expect(html).toContain('文件夹：Camera');
    // The disclosure belongs to the sheet, not to permanent body text.
    expect(html).not.toContain(zh('androidPhotos.disclosure'));
    expect(html).not.toContain(zh('androidDirectory.disclosure'));
  });

  it('renders nothing while the chat has no attachment selection', () => {
    expect(
      render(AndroidAttachmentChips, {
        photoBatch: { count: null, working: false, failed: false },
        directory: {
          folderName: null,
          working: false,
          failed: false,
          revoked: false,
        },
      }),
    ).toBe('');
  });

  it('says when the folder grant is gone', () => {
    const html = render(AndroidAttachmentChips, {
      photoBatch: { count: null, working: false, failed: false },
      directory: {
        folderName: null,
        working: false,
        failed: false,
        revoked: true,
      },
    });
    expect(html).toContain(zh('androidDirectory.revoked'));
  });
});

/**
 * The folders Android still holds a grant for, listed where the user already goes to attach
 * something: the switch is what the Agent may read, the revoke is the system grant itself.
 */
describe('authorized folder list', () => {
  const folders = [
    {
      uri: 'content://com.android.externalstorage.documents/tree/primary%3ADownload%2F整理测试',
      name: '整理测试',
      agentEnabled: true,
      writable: true,
    },
    {
      uri: 'content://com.android.externalstorage.documents/tree/primary%3ADocuments',
      name: 'Documents',
      agentEnabled: false,
      writable: false,
    },
  ];

  function sheet(withRoots: boolean) {
    return render(AndroidAttachmentActions, {
      selections: selections(withRoots ? { roots: folders } : {}),
      onPickPhoto: noop,
      onAction: (action: () => void) => action(),
    });
  }

  it('names each folder with its switch and a revoke', () => {
    const html = sheet(true);
    expect(html).toContain(zh('androidDirectory.rootsTitle'));
    expect(html).toContain('整理测试');
    expect(html).toContain('Documents');
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-checked="false"');
    // A folder authorized before writing existed says so and offers the fix, rather than failing
    // a write mid-answer.
    expect(html).toContain(zh('androidDirectory.readOnly'));
    expect(html).toContain(zh('androidDirectory.authorizeWrite'));
    expect(
      html.match(new RegExp(zh('androidDirectory.revokeRoot'), 'g')),
    ).toHaveLength(2);
  });

  it('says nothing before a folder has been authorized', () => {
    expect(sheet(false)).not.toContain(zh('androidDirectory.rootsTitle'));
  });
});
