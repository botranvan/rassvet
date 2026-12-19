/**
 * Real-time performance of a VM or host (vim25 `QueryPerf` through
 * `/api/platform/vim/<vc>/perf/<type>/<id>`): the last hour of CPU, memory, network and disk,
 * one small chart per measure (one series each, one y-axis each), with a hover readout
 * and a table view.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button, Card, ErrorNotice } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { vim } from "./api";

type Series = { metric: string; unit: string; values: (number | null)[] };
type Perf = { times: string[]; series: Series[] };

const TITLE: Record<string, string> = {
  "cpu.usage.average": "CPU usage",
  "mem.usage.average": "Memory usage",
  "net.usage.average": "Network",
  "disk.usage.average": "Disk",
};

const isPct = (s: Series) => s.unit === "percent";

/** KB/s → "1.2 MB/s"; percent → "12.5 %". */
function fmt(s: Series, v: number | null | undefined) {
  if (v == null) return "—";
  if (isPct(s)) return `${v.toFixed(1)} %`;
  if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} GB/s`;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} MB/s`;
  return `${Math.round(v)} KB/s`;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * A round upper bound for the y-axis of a KB/s series (1, 2, 5 × 10ⁿ in the unit the
 * labels use, so ticks read "5.0 MB/s", not "4.9 MB/s").
 */
function niceMax(max: number) {
  if (max <= 0) return 1;
  const base = max >= 1024 * 1024 ? 1024 * 1024 : max >= 1024 ? 1024 : 1;
  const m = max / base;
  const p = 10 ** Math.floor(Math.log10(m));
  return ([1, 2, 5, 10].find((k) => k * p >= m) ?? 10) * p * base;
}

function Chart({ s, times }: { s: Series; times: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(480);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 150;
  const pad = { l: 68, r: 8, t: 8, b: 22 };
  const n = s.values.length;
  const nums = s.values.filter((v): v is number => v != null);
  const max = isPct(s) ? 100 : niceMax(Math.max(0, ...nums));
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * (w - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - Math.min(v, max) / max) * (H - pad.t - pad.b);
  // Gaps (no sample) break the line rather than dropping to zero.
  let d = "";
  s.values.forEach((v, i) => {
    if (v == null) return;
    d += `${i > 0 && s.values[i - 1] != null ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  });
  const last = [...s.values].reverse().find((v) => v != null);
  const avg = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  const peak = nums.length ? Math.max(...nums) : null;
  const ticks = [0, max / 2, max];
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    if (n < 1) return;
    const i = Math.round(((px - pad.l) / (w - pad.l - pad.r)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const hv = hover != null ? s.values[hover] : null;
  return (
    <Card title={tr(TITLE[s.metric] ?? s.metric)} actions={<span className="text-sm tabular-nums">{fmt(s, last)}</span>}>
      <div ref={box} className="relative">
        <svg
          width={w}
          height={H}
          role="img"
          aria-label={tr("{what}: now {now}, average {avg}, peak {peak}", { what: tr(TITLE[s.metric] ?? s.metric), now: fmt(s, last), avg: fmt(s, avg), peak: fmt(s, peak) })}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          className="block touch-none"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeWidth={1} />
              <text x={pad.l - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--color-muted)">
                {fmt(s, t)}
              </text>
            </g>
          ))}
          {times.length > 0 && (
            <>
              <text x={pad.l} y={H - 6} fontSize={11} fill="var(--color-muted)">
                {time(times[0])}
              </text>
              <text x={w - pad.r} y={H - 6} textAnchor="end" fontSize={11} fill="var(--color-muted)">
                {time(times[times.length - 1])}
              </text>
            </>
          )}
          <path d={d} fill="none" stroke="var(--color-chart)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover != null && (
            <>
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="var(--color-muted)" strokeWidth={1} strokeDasharray="3 3" />
              {hv != null && <circle cx={x(hover)} cy={y(hv)} r={4} fill="var(--color-chart)" stroke="var(--color-panel)" strokeWidth={2} />}
            </>
          )}
        </svg>
        {hover != null && (
          <div
            className="pointer-events-none absolute top-1 rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs shadow-sm"
            style={x(hover) > w / 2 ? { right: w - x(hover) + 10 } : { left: x(hover) + 10 }}
          >
            <div className="text-muted">{times[hover] ? time(times[hover]) : ""}</div>
            <div className="font-medium tabular-nums">{fmt(s, hv)}</div>
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">{tr("Average {avg} · peak {peak}", { avg: fmt(s, avg), peak: fmt(s, peak) })}</p>
    </Card>
  );
}

function PerfTable({ p }: { p: Perf }) {
  const rows = p.times.map((t, i) => ({ t, i })).reverse();
  return (
    <div className="max-h-[28rem] overflow-auto rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-panel text-left text-muted">
          <tr>
            <th className="px-3 py-2 font-medium">{tr("Time")}</th>
            {p.series.map((s) => (
              <th key={s.metric} className="px-3 py-2 text-right font-medium">
                {tr(TITLE[s.metric] ?? s.metric)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map(({ t, i }) => (
            <tr key={t}>
              <td className="px-3 py-1.5 text-muted">{new Date(t).toLocaleTimeString()}</td>
              {p.series.map((s) => (
                <td key={s.metric} className="px-3 py-1.5 text-right tabular-nums">
                  {fmt(s, s.values[i])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PerformancePanel({ vc, type, entity }: { vc: string; type: "VirtualMachine" | "HostSystem"; entity: string }) {
  const q = useQuery({
    queryKey: ["vsphere", vc, "vim:perf", type, entity],
    queryFn: () => vim.get<Perf>(vc, `perf/${type}/${encodeURIComponent(entity)}`),
    // Live metric chart: refreshed at the sample interval while shown (layout.md §6).
    refetchInterval: 20_000,
    retry: false,
  });
  const [table, setTable] = useState(false);
  const p = q.data;
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <p className="text-sm text-muted">{tr("Real-time statistics: the last hour, one sample every 20 seconds.")}</p>
        {p && p.series.length > 0 && (
          <Button className="ml-auto" onClick={() => setTable(!table)}>
            {table ? tr("Show charts") : tr("Show as table")}
          </Button>
        )}
      </div>
      <ErrorNotice error={q.error} className="mb-3" />
      {q.isPending && <p className="text-sm text-muted">{tr("Loading…")}</p>}
      {p && p.series.length === 0 && <p className="text-sm text-muted">{tr("vCenter has no real-time statistics for this object (it may be powered off).")}</p>}
      {p && p.series.length > 0 && (table ? <PerfTable p={p} /> : <div className="grid gap-4 lg:grid-cols-2">{p.series.map((s) => <Chart key={s.metric} s={s} times={p.times} />)}</div>)}
    </div>
  );
}
