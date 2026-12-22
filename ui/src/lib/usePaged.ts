import { useEffect, useState } from "react";

/**
 * Client-side paging for blocks that are not a `DataTable` (cards of a grid, a list inside a
 * card). Pair it with `<Pagination {...paged} />`. The page size is remembered under `id`
 * (like a table's `tableId`); the page goes back to the first one when `reset` changes
 * (a filter) and stays in range when the list shrinks.
 */
export function usePaged<T>(items: T[], id: string, sizes: number[], reset?: unknown) {
  const key = `rassvet.paged.${id}.pageSize`;
  const [pageSize, setSize] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(key));
      return sizes.includes(n) ? n : sizes[0];
    } catch {
      return sizes[0];
    }
  });
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pages - 1);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setPage(0), [reset, pageSize]);
  return {
    rows: items.slice(current * pageSize, current * pageSize + pageSize),
    total: items.length,
    page: current,
    pages,
    pageSize,
    sizes,
    onPage: setPage,
    onPageSize: (n: number) => {
      setSize(n);
      try {
        localStorage.setItem(key, String(n));
      } catch {
        /* storage unavailable: the size lasts for this page view only */
      }
    },
  };
}
