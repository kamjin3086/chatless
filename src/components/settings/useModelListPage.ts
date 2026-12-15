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

/** How many rows a list area of this height holds, within the page limits. */
function pageSizeForHeight(
  height: number,
  rowHeight: number,
  spare: number,
): number {
  return Math.max(
    1,
    Math.min(MAX_PAGE_SIZE, Math.floor((height - spare) / rowHeight)),
  );
}

/**
 * The page size a measured list area decides, or null when the area is not a
 * constraint worth measuring and the last good page size stands.
 *
 * The content is the rendered list's own height, not the area's
 * scrollHeight: in a browser scrollHeight is never smaller than the area
 * itself, so an area with room to spare reads scrollHeight equal to its own
 * height, and a decision taken against scrollHeight mistakes every roomy area
 * for a hugging one - the page shrinks but never grows. An area hugging its
 * content is not a constraint - measuring it would shrink the page one row at
 * a time down to a single row - while an area with content overflowing it, or
 * room to grow into, decides the page from the room it leaves.
 */
export function measuredPageSize(
  areaHeight: number,
  contentHeight: number,
  rowHeight: number,
  spare: number,
): number | null {
  if (areaHeight < MIN_USABLE_HEIGHT || rowHeight <= 0) return null;
  if (Math.abs(areaHeight - contentHeight) <= CONTENT_HUG_TOLERANCE)
    return null;
  return pageSizeForHeight(areaHeight, rowHeight, spare);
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
  /**
   * Attach to the list area: its height decides how many rows a page holds.
   * A callback ref, not a ref object: the panel's area lives in a dialog
   * portal that mounts when the dialog opens and is replaced whenever the
   * portal rebuilds, and the measurement has to follow the element that is
   * actually attached, cleaning up when it detaches.
   */
  containerRef: (node: HTMLDivElement | null) => void;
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
  /**
   * The list area's element, tracked through its real lifecycle: the panel's
   * area mounts in a dialog portal when the dialog opens and is replaced
   * whenever the portal rebuilds, and an observer attached to one read of a
   * ref would keep watching a node that is no longer on screen. The callback
   * ref reports every attach and detach; the effect below observes whatever
   * node is attached now and disconnects when it goes.
   */
  const [containerNode, setContainerNode] =
    React.useState<HTMLDivElement | null>(null);
  const containerRef = React.useCallback((node: HTMLDivElement | null) => {
    setContainerNode((prev) => (prev === node ? prev : node));
  }, []);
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
    const area = containerNode;
    const root = rootRef?.current ?? null;
    if ((!area && !root) || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const measure = () => {
      const rootEl = rootRef?.current ?? null;
      let h = area?.clientHeight ?? 0;
      if (rootEl) {
        // The settings list area can shrink to its content; then the root's
        // remainder height is the real constraint, and a page is never
        // counted as a couple of rows.
        const contentH = contentRef?.current?.offsetHeight ?? 0;
        const toolbar = rootEl.firstElementChild as HTMLElement | null;
        const fromRoot = rootEl.clientHeight - (toolbar?.offsetHeight ?? 0) - 8;
        const collapsed = h > 0 && contentH > 0 && Math.abs(h - contentH) < 12;
        if (fromRoot > h + 24 || collapsed) h = Math.max(h, fromRoot);
      } else if (area) {
        // The panel's list area: the rendered list's own height is the
        // content the area is judged against. Reading scrollHeight here
        // instead would mistake every roomy area for a hugging one - in a
        // browser scrollHeight is never smaller than the area - and the page
        // would shrink but never grow.
        const contentH =
          (area.querySelector('ul') as HTMLElement | null)?.offsetHeight ?? 0;
        const measuredRow = (area.querySelector('li') as HTMLElement | null)
          ?.offsetHeight;
        const next = measuredPageSize(
          area.clientHeight,
          contentH,
          rowHeight ?? measuredRow ?? 0,
          spare,
        );
        if (next !== null) {
          setPageSize((prev) => (prev === next ? prev : next));
        }
        return;
      }
      if (h < MIN_USABLE_HEIGHT) return;
      const measuredRow = (area?.querySelector('li') as HTMLElement | null)
        ?.offsetHeight;
      const rowH = rowHeight ?? measuredRow ?? 0;
      if (rowH <= 0) return;
      const next = pageSizeForHeight(h, rowH, spare);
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
    // The effect keys on the attached area node, so a portal that mounts late
    // or replaces the node is observed from the moment it attaches, and the
    // cleanup above disconnects when it detaches. The measurement repeats
    // whenever the rows or the open context change, and on every resize the
    // observer reports.
  }, [
    containerNode,
    resetKey,
    rows.length,
    rootRef,
    contentRef,
    rowHeight,
    spare,
  ]);

  return { containerRef, pageItems, page, setPage: setPageState, totalPages };
}
