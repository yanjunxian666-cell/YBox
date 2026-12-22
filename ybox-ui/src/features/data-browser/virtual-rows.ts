import { useCallback, useEffect, useState } from "react";

export const VIRTUAL_ROW_THRESHOLD = 80;
const OVERSCAN_ROWS = 8;
const DEFAULT_ROW_HEIGHT = 33;
const DEFAULT_HEADER_HEIGHT = 44;

export interface VirtualRange {
  /** 渲染范围内的起始行（含）。 */
  start: number;
  /** 渲染范围内的结束行（不含）。 */
  end: number;
  /** 顶部占位高度，保持滚动条与总行数一致。 */
  topHeight: number;
  /** 底部占位高度。 */
  bottomHeight: number;
  virtualized: boolean;
}

/**
 * 计算固定行高表格的可见窗口。
 * 小表格或无法测量（如 jsdom 中 clientHeight 为 0）时返回全量行。
 */
export function virtualRange(
  rowCount: number,
  scrollTop: number,
  viewportHeight: number,
  headerHeight: number,
  rowHeight: number,
  overscan = OVERSCAN_ROWS,
  threshold = VIRTUAL_ROW_THRESHOLD,
): VirtualRange {
  if (rowCount <= threshold || viewportHeight <= 0 || rowHeight <= 0) {
    return { start: 0, end: rowCount, topHeight: 0, bottomHeight: 0, virtualized: false };
  }
  const maxBodyScroll = Math.max(
    0,
    rowCount * rowHeight - viewportHeight + overscan * rowHeight,
  );
  const bodyScroll = Math.min(maxBodyScroll, Math.max(0, scrollTop - Math.max(0, headerHeight)));
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const start = Math.max(0, Math.min(rowCount, Math.floor(bodyScroll / rowHeight) - overscan));
  const end = Math.min(rowCount, start + visibleCount);
  return {
    start,
    end,
    topHeight: Math.round(start * rowHeight),
    bottomHeight: Math.round((rowCount - end) * rowHeight),
    virtualized: true,
  };
}

interface VirtualState {
  scrollTop: number;
  viewportHeight: number;
  headerHeight: number;
  rowHeight: number;
}

/**
 * 监听滚动容器并测量表头与首行高度；返回需要渲染的行窗口与上下占位高度。
 */
export function useVirtualRows(
  containerRef: { current: HTMLDivElement | null },
  rowCount: number,
  layoutKey: string,
): VirtualRange {
  const [state, setState] = useState<VirtualState>({
    scrollTop: 0,
    viewportHeight: 0,
    headerHeight: DEFAULT_HEADER_HEIGHT,
    rowHeight: DEFAULT_ROW_HEIGHT,
  });
  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const viewportHeight = container.clientHeight;
    const header = container.querySelector("thead");
    const headerHeight = header?.getBoundingClientRect().height ?? 0;
    const sampleRow = container.querySelector<HTMLElement>("tbody tr[data-virtual-row]");
    const rowHeight = sampleRow?.getBoundingClientRect().height ?? 0;
    setState((current) => {
      const next: VirtualState = {
        scrollTop: container.scrollTop,
        viewportHeight,
        headerHeight: headerHeight > 0 ? headerHeight : current.headerHeight,
        rowHeight: rowHeight > 0 ? rowHeight : current.rowHeight,
      };
      const unchanged = Math.abs(next.scrollTop - current.scrollTop) < 0.5
        && next.viewportHeight === current.viewportHeight
        && Math.abs(next.headerHeight - current.headerHeight) < 0.5
        && Math.abs(next.rowHeight - current.rowHeight) < 0.5;
      return unchanged ? current : next;
    });
  }, [containerRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = () => {
      setState((current) => (
        current.scrollTop === container.scrollTop
          ? current
          : { ...current, scrollTop: container.scrollTop }
      ));
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(() => measure());
    observer?.observe(container);
    measure();
    return () => {
      container.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [containerRef, measure]);

  useEffect(() => {
    measure();
  }, [measure, rowCount, layoutKey]);

  return virtualRange(
    rowCount,
    state.scrollTop,
    state.viewportHeight,
    state.headerHeight,
    state.rowHeight,
  );
}
