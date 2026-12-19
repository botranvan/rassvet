import { type ReactNode, useId, useState } from "react";
import { Icon, Input } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface CheckColumn<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** The cell as text: its hover title (the cell is cut with "…") and what the filter box matches. */
  text: (row: T) => string | undefined;
  /** CSS width, e.g. "8rem"; columns without one share the rest. */
  width?: string;
  mono?: boolean;
}

/**
 * Rows to tick in a form (the hosts of a new cluster, the components of a workload domain):
 * column headings, long values cut with "…" and shown in full on hover, a "select all" box,
 * and a filter box once there are many rows. Clicking anywhere on a row ticks it.
 */
export function CheckTable<T>({
  rows,
  columns,
  rowKey,
  chosen,
  onChange,
  label,
  filterFrom = 8,
}: {
  rows: T[];
  columns: CheckColumn<T>[];
  rowKey: (row: T) => string;
  chosen: string[];
  onChange: (keys: string[]) => void;
  /** What the rows are, e.g. "Hosts": names the filter box and the "select all" box. */
  label: string;
  /** Show the filter box from this many rows on. */
  filterFrom?: number;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const filtering = rows.length >= filterFrom;
  const needle = filtering ? q.trim().toLowerCase() : "";
  const shown = needle ? rows.filter((r) => columns.some((c) => c.text(r)?.toLowerCase().includes(needle))) : rows;
  const keys = shown.map(rowKey);
  const all = keys.length > 0 && keys.every((k) => chosen.includes(k));
  const some = keys.some((k) => chosen.includes(k));
  const head = "py-2 pr-3 font-medium shadow-[inset_0_-1px_0_var(--color-line)]";
  return (
    <div className="space-y-2">
      {filtering && (
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("Filter")} aria-label={tr("Filter {what}", { what: label.toLowerCase() })} className="h-9 pl-9" />
        </div>
      )}
      <div className="max-h-56 overflow-y-auto rounded-md border border-line">
        <table className="w-full table-fixed text-sm">
          <thead className="sticky top-0 z-[1] bg-panel">
            <tr className="text-left text-muted">
              <th className={cn(head, "w-10 pl-3")}>
                <input
                  type="checkbox"
                  aria-label={tr("Select all {what}", { what: label.toLowerCase() })}
                  checked={all}
                  disabled={keys.length === 0}
                  ref={(el) => {
                    if (el) el.indeterminate = some && !all;
                  }}
                  onChange={() => onChange(all ? chosen.filter((k) => !keys.includes(k)) : [...chosen, ...keys.filter((k) => !chosen.includes(k))])}
                  className="size-4 accent-cable"
                />
              </th>
              {columns.map((c) => (
                <th key={c.key} style={c.width ? { width: c.width } : undefined} className={cn(head, "truncate")} title={c.header}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => {
              const k = rowKey(r);
              const box = `${id}-${i}`;
              return (
                <tr key={k} className="border-b border-line last:border-0 hover:bg-surface/60">
                  <td className="py-2 pl-3">
                    <input id={box} type="checkbox" checked={chosen.includes(k)} onChange={(e) => onChange(e.target.checked ? [...chosen, k] : chosen.filter((x) => x !== k))} className="size-4 accent-cable" />
                  </td>
                  {columns.map((c) => (
                    <td key={c.key} className="py-2 pr-3">
                      <label htmlFor={box} className={cn("block cursor-pointer truncate", c.mono && "font-mono text-xs")} title={c.text(r)}>
                        {c.cell(r)}
                      </label>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && <p className="px-3 py-4 text-center text-sm text-muted">{tr("Nothing matches the filter.")}</p>}
      </div>
    </div>
  );
}
