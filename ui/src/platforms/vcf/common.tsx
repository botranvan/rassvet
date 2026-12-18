import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Dialog } from "@/components/Dialog";
import { useToast } from "@/components/Toast";
import { Button, ErrorNotice, StatusDot } from "@/components/ui";
import { cn } from "@/lib/utils";
import { tr } from "@/lib/i18n";
import { statusTone, words } from "./api";

export function VcfStatus({ status }: { status?: string }) {
  return <StatusDot status={statusTone(status)} label={words(status)} />;
}

/** Used / total bar with its percentage (hosts' CPU, memory, storage). */
export function Usage({ pct, text, title }: { pct: number | null; text?: string; title?: string }) {
  if (pct === null) return <span className="text-muted">—</span>;
  return (
    <div className="min-w-0" title={title ?? text}>
      <div className="flex justify-between gap-2 text-xs">
        <span className="truncate text-muted">{text}</span>
        <span className="shrink-0 text-muted tabular-nums">{Math.round(pct)}%</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/8">
        <div
          className={cn("h-full rounded-full", pct >= 90 ? "bg-led-red" : pct >= 75 ? "bg-led-amber" : "bg-cable")}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
    </div>
  );
}

const f = (mb: number) => (mb >= 1024 * 1024 ? `${(mb / 1024 / 1024).toFixed(1)} TiB` : mb >= 1024 ? `${(mb / 1024).toFixed(0)} GiB` : `${mb} MiB`);

/** `12 GiB / 64 GiB` from MB figures. */
export function mbText(used?: number, total?: number) {
  return total ? `${f(used ?? 0)} / ${f(total)}` : "";
}

/** `of 64 GiB` from MB figures (short text over a usage bar). */
export function mbOf(total?: number) {
  return total ? `of ${f(total)}` : "";
}

/**
 * One platform operation in a dialog (like ActionDialog, but refreshing the platform's cached
 * lists: `["vcf"]` by default, `["vsphere"]` for vCenter). Long operations answer with a
 * task: the toast says so.
 */
export function VcfAction<R = unknown>({
  onClose,
  title,
  description,
  submitLabel,
  run,
  done,
  danger,
  canSubmit = true,
  size = "sm",
  children,
  scope = "vcf",
  onDone,
}: {
  scope?: "vcf" | "vsphere" | "nsx" | "ops";
  onDone?: (r: R) => void;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  submitLabel: string;
  run: () => Promise<R>;
  /** Toast text after success (or a function of the result). */
  done: string | ((r: R) => string);
  danger?: boolean;
  canSubmit?: boolean;
  size?: "sm" | "md" | "lg" | "xl";
  children?: ReactNode;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: run,
    onSuccess: (r) => {
      toast(typeof done === "function" ? done(r) : done);
      qc.invalidateQueries({ queryKey: [scope] });
      onDone?.(r);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size={size}
      title={title}
      description={description}
      onSubmit={() => canSubmit && !m.isPending && m.mutate()}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {tr("Cancel")}
          </Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} busy={m.isPending} disabled={!canSubmit}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {children}
      <ErrorNotice error={m.error} />
    </Dialog>
  );
}

export { VcfAction as PlatformAction };
