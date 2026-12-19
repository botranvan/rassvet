import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SimpleColumn<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Hover text of a cut cell; defaults to the cell itself when it is text or a number. */
  title?: (row: T) => string | undefined;
  /** CSS width, e.g. "8rem"; columns without one share the rest. */
  width?: string;
  className?: string;
  mono?: boolean;
  /** Not cut with "…" (badges, buttons, values on several lines). */
  wrap?: boolean;
}

/**
 * A short list with column headings, for the few rows inside a card on a detail page (a
 * host's physical adapters, a cluster's hosts). Lists people search, sort, page or export
 * are a DataTable.
 */
export function SimpleTable<T>({
  rows,
  columns,
  rowKey,
  empty,
  minWidth,
}: {
  rows: T[];
  columns: SimpleColumn<T>[];
  rowKey: (row: T) => string;
  empty?: ReactNode;
  /** Below this width (CSS length) the table scrolls sideways instead of squeezing. */
  minWidth?: string;
}) {
  if (rows.length === 0) return empty ? <p className="px-5 py-4 text-sm text-muted">{empty}</p> : null;
  const pad = (i: number) => (i === 0 ? "pr-3 pl-5" : i === columns.length - 1 ? "pr-5 pl-3" : "px-3");
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed text-sm" style={minWidth ? { minWidth } : undefined}>
        <thead>
          <tr className="border-b border-line text-left text-muted">
            {columns.map((c, i) => (
              <th key={c.key} style={c.width ? { width: c.width } : undefined} className={cn("truncate py-2 font-medium", pad(i), c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-b border-line last:border-0">
              {columns.map((c, i) => {
                const v = c.cell(r);
                const title = c.title?.(r) ?? (typeof v === "string" || typeof v === "number" ? String(v) : undefined);
                return (
                  <td key={c.key} className={cn("py-2.5", pad(i), c.mono && "font-mono text-[12.5px]", c.className)}>
                    {c.wrap ? (
                      v
                    ) : (
                      <div className="truncate" title={title}>
                        {v}
                      </div>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
