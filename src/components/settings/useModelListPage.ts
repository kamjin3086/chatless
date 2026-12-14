'use client';

import * as React from 'react';

/** The page size a list starts at, before the first measurement says otherwise. */
const DEFAULT_PAGE_SIZE = 12;
/** Below this measured height there is no room to paginate by; the last good
 * page size stands. */
const MIN_USABLE_HEIGHT = 80;
/** How many rows a page may hold, however tall the list area grows. */
const MAX_PAGE_SIZE = 30;
/** How close the list area may hug its content and still count as
 * content-sized rather than a constraint worth measuring. */
const CONTENT_HUG_TOLERANCE = 8;

/**
 * The page on screen, clamped into the pages the rows fill. Rows shrinking
 * under the page - the last row of a page reticked off - clamp the page back
 * instead of showing an empty one.
 */
export function clampPage(page: number, totalPages: number): number {
  return Math.min(Math.max(1, page), totalPages);
}

export interface UseModelListPageOptions {
  /**
   * The root container, when the list area can shrink to its content: then
   * the root's remainder height - the root minus its first child, the
   * toolbar - stands in for the area's own height, so a page is never counted
   * as a couple of rows. `contentRef` probes the content height the shrink is
   * judged against. The settings list uses this; the enablement panel has a
   * list area of its own to measure.
   */
  rootRef?: React.RefObject<HTMLElement | null>;
  contentRef?: React.RefObject<HTMLElement | null>;
  /**
   * Pixel height of one rendered row. Omitted, the first rendered row is
   * measured, so a panel paginates by its real rows rather than the settings
   * list's.
   */
  rowHeight?: number;
  /** Pixels kept out of the measured height: group headers, bottom padding. */
  spare?: number;
}

export interface ModelListPage<T> {
  /** Attach to the list area: its height decides how many rows a page holds. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** The rows of the page on screen - sliced for display, nothing more. */
  pageItems: readonly T[];
  /** The page on screen, clamped into 1..totalPages. */
  page: number;
  /** Move to a page; the render clamps whatever it is handed. */
  setPage: React.Dispatch<React.SetStateAction<number>>;
  /** How many pages the rows fill. */
  totalPages: number;
}

/**
 * The measured pagination the settings list grew: a list area whose height
 * decides how many rows a page holds, and a page sliced for display only.
 *
 * The slice never decides scope: what a bulk action reaches is the rows handed
 * in, however the pages fall. A new `resetKey` - a new tab, search or lens -
 * starts the list at page one, and rows shrinking under the page clamp the
 * page back instead of showing an empty one.
 */
export function useModelListPage<T>(
  rows: readonly T[],
  resetKey: string,
  options: UseModelListPageOptions = {},
): ModelListPage<T> {
  const { rootRef, contentRef, rowHeight, spare = 0 } = options;
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = React.useState(DEFAULT_PAGE_SIZE);
  const [pageState, setPageState] = React.useState(1);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize) || 1);
  const page = clampPage(pageState, totalPages);
  const pageItems = rows.slice((page - 1) * pageSize, page * pageSize);

  // A new tab, a new search or a new lens starts the list over at page one.
  React.useEffect(() => {
    setPageState(1);
  }, [resetKey]);

  // The page is clamped in the render above; this keeps the state itself in
  // step, so the next navigation moves from the page actually on screen.
  React.useEffect(() => {
    if (pageState !== page) setPageState(page);
  }, [pageState, page]);

  React.useEffect(() => {
    const area = containerRef.current;
    const root = rootRef?.current ?? null;
    if ((!area && !root) || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const measure = () => {
      const areaEl = containerRef.current;
      const rootEl = rootRef?.current ?? null;
      let h = areaEl?.clientHeight ?? 0;
      if (rootEl) {
        // The settings list area can shrink to its content; then the root's
        // remainder height is the real constraint, and a page is never
        // counted as a couple of rows.
        const contentH = contentRef?.current?.offsetHeight ?? 0;
        const toolbar = rootEl.firstElementChild as HTMLElement | null;
        const fromRoot = rootEl.clientHeight - (toolbar?.offsetHeight ?? 0) - 8;
        const collapsed = h > 0 && contentH > 0 && Math.abs(h - contentH) < 12;
        if (fromRoot > h + 24 || collapsed) h = Math.max(h, fromRoot);
      } else if (
        areaEl &&
        Math.abs(areaEl.clientHeight - areaEl.scrollHeight) <=
          CONTENT_HUG_TOLERANCE
      ) {
        // Without a root to fall back on, an area hugging its content is not
        // a constraint: measuring it would shrink the page one row at a time
        // down to a single row. Only a real fit - content overflowing, or
        // room to grow into - is measured.
        return;
      }
      if (h < MIN_USABLE_HEIGHT) return;
      const measuredRow = (areaEl?.querySelector('li') as HTMLElement | null)
        ?.offsetHeight;
      const rowH = rowHeight ?? measuredRow ?? 0;
      if (rowH <= 0) return;
      const next = Math.max(
        1,
        Math.min(MAX_PAGE_SIZE, Math.floor((h - spare) / rowH)),
      );
      setPageSize((prev) => (prev === next ? prev : next));
    };
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    if (area) ro.observe(area);
    if (root) ro.observe(root);
    measure();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // The refs bind before this effect runs; the measurement repeats whenever
    // the rows or the open context change, and on every resize the observer
    // reports.
  }, [resetKey, rows.length, rootRef, contentRef, rowHeight, spare]);

  return { containerRef, pageItems, page, setPage: setPageState, totalPages };
}
