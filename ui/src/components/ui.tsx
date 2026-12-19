import {
  type ButtonHTMLAttributes,
  type TextareaHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  forwardRef,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Floating } from "./Floating";
import { lookupIcon } from "./icons";
import { tr } from "@/lib/i18n";

// ---------------------------------------------------------------- Button

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; busy?: boolean }
>(function Button({ variant = "secondary", busy, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      disabled={disabled || busy}
      className={cn(
        "inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-medium",
        "transition-colors disabled:cursor-not-allowed disabled:opacity-55",
        variant === "primary" && "bg-cable text-white hover:brightness-110",
        variant === "secondary" && "border border-line bg-panel hover:bg-surface",
        variant === "ghost" && "hover:bg-ink/5",
        variant === "danger" && "bg-led-red text-white hover:brightness-110",
        className,
      )}
      {...rest}
    >
      {busy && (
        <span className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
      )}
      {children}
    </button>
  );
});

// ---------------------------------------------------------------- Form fields

const fieldBase =
  "h-10 w-full rounded-md border border-line bg-panel px-3 text-sm text-ink placeholder:text-muted/70 " +
  "focus:border-cable focus:outline-none focus:ring-3 focus:ring-cable/15";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    if (rest.type === "number" && rest.value !== undefined) return <NumberInput ref={ref} className={className} {...rest} />;
    return <input ref={ref} className={cn(fieldBase, className)} {...rest} />;
  },
);

/**
 * A number field shows what is typed while it has the focus, not the number its owner made of
 * it: a form that keeps a number turns an emptied field back into 0 (or its minimum) at once,
 * so the old digits could never be deleted to type new ones. The owner's number comes back
 * when the field loses the focus.
 */
const NumberInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function NumberInput({ className, value, onChange, onBlur, ...rest }, ref) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
      <input
        ref={ref}
        className={cn(fieldBase, className)}
        {...rest}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange?.(e);
        }}
        onBlur={(e) => {
          setDraft(null);
          // React leaves "03" in a field whose value is 3: write the number as it is kept.
          if (typeof value === "number") e.currentTarget.value = String(value);
          onBlur?.(e);
        }}
      />
    );
  },
);

export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldBase, "pr-8", className)} {...rest} />;
}

// ---------------------------------------------------------------- Icon

/** Renders a lucide icon by kebab-case name (as sent in nav items). */
export function Icon({ name, className }: { name: string; className?: string }) {
  const C = lookupIcon(name);
  return <C aria-hidden className={cn("size-4 shrink-0", className)} />;
}

// ---------------------------------------------------------------- Status

export type Status = "ok" | "warn" | "error" | "off";

/** A status LED. Use only for real resource state. */
export function StatusDot({ status, label }: { status: Status; label?: string }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          status === "ok" && "bg-led-green shadow-[0_0_6px] shadow-led-green/60",
          status === "warn" && "bg-led-amber shadow-[0_0_6px] shadow-led-amber/60",
          status === "error" && "bg-led-red shadow-[0_0_6px] shadow-led-red/60",
          status === "off" && "bg-muted/40",
        )}
      />
      {label && (
        <span className="truncate" title={tr(label)}>
          {tr(label)}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- Errors

export function ErrorNotice({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  const requestId = error instanceof ApiError ? error.requestId : null;
  return (
    <div
      role="alert"
      className={cn(
        "rounded-md border border-led-red/30 bg-led-red/8 px-3 py-2.5 text-sm",
        className,
      )}
    >
      <p>{message}</p>
      {requestId && (
        <p className="mt-1 text-xs text-muted">
          {tr("Request ID")}{" "}<code className="font-mono select-all">{requestId}</code>
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Page layout

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 flex-1 basis-80">
        <h1 className="truncate text-2xl font-semibold tracking-tight" title={title}>
          {title}
        </h1>
        {description && (
          // Page descriptions explain the page, so they wrap instead of being cut with "…".
          <p className="mt-1 max-w-[100ch] text-sm text-pretty break-words text-muted">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- Popover menu

export function Popover({
  trigger,
  children,
  align = "end",
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "start" | "end";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      <Floating anchor={ref.current} open={open} onClose={() => setOpen(false)} align={align} maxHeight={520}>
        <div className={cn("overflow-y-auto p-1", className)}>{children(() => setOpen(false))}</div>
      </Floating>
    </div>
  );
}

export function MenuItem({
  active,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface [&>span]:truncate",
        active && "text-cable font-medium",
        className,
      )}
      {...rest}
    />
  );
}

// ---------------------------------------------------------------- More form controls

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(fieldBase, "h-auto min-h-20 py-2", className)} {...rest} />;
}

/** On/off switch with a visible label (role="switch"). */
export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
  size = "md",
  title,
  className,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
  /** "sm": a compact toggle with a small, plain label, for table rows. */
  size?: "sm" | "md";
  title?: string;
  className?: string;
}) {
  const id = useId();
  const sm = size === "sm";
  return (
    <div className={cn("flex gap-3", sm ? "items-center gap-2" : "items-start", className)} title={title}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative shrink-0 rounded-full transition-colors disabled:opacity-50",
          sm ? "h-4 w-7" : "mt-0.5 h-5 w-9",
          checked ? "bg-cable" : "bg-ink/20",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 rounded-full bg-white shadow transition-transform",
            sm ? "size-3" : "size-4",
            checked && (sm ? "translate-x-3" : "translate-x-4"),
          )}
        />
      </button>
      <label htmlFor={id} className={sm ? "cursor-pointer text-xs whitespace-nowrap text-muted" : "text-sm"}>
        <span className={sm ? undefined : "font-medium"}>{label}</span>
        {hint && <span className="block text-xs whitespace-normal text-muted">{hint}</span>}
      </label>
    </div>
  );
}

export function Checkbox({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={cn("flex items-center gap-2.5 text-sm", disabled ? "opacity-50" : "cursor-pointer")}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 rounded border-line accent-cable"
      />
      {children}
    </label>
  );
}

// ---------------------------------------------------------------- Display

export function Badge({
  children,
  tone = "neutral",
  onRemove,
  removeLabel,
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "warn";
  onRemove?: () => void;
  removeLabel?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 max-w-56 items-center gap-1 rounded-md px-2 text-xs font-medium",
        tone === "neutral" && "bg-ink/6 text-ink",
        tone === "accent" && "bg-cable-soft text-cable",
        tone === "warn" && "bg-led-amber/15 text-[#9a6412] dark:text-led-amber",
      )}
    >
      <span className="truncate" title={typeof children === "string" ? children : undefined}>
        {children}
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel ?? tr("Remove")}
          className="-mr-1 rounded p-0.5 opacity-60 hover:bg-ink/10 hover:opacity-100"
        >
          <Icon name="x" className="size-3" />
        </button>
      )}
    </span>
  );
}

export function Card({
  title,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** No body padding (for tables and lists that draw their own rows). */
  flush?: boolean;
}) {
  return (
    <section className={cn("min-w-0 rounded-lg border border-line bg-panel", className)}>
      {(title || actions) && (
        <div className="flex min-h-12 items-center gap-3 border-b border-line px-5 py-2.5">
          {title && (
            <h2 className="min-w-0 truncate text-sm font-semibold" title={typeof title === "string" ? title : undefined}>
              {title}
            </h2>
          )}
          {actions && <div className="ml-auto flex flex-wrap justify-end gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn(!flush && "px-5 py-4")}>{children}</div>
    </section>
  );
}

/** Label/value rows for detail pages. Long values are cut with "…" unless `wrap`. */
export function Detail({ label, children, wrap }: { label: string; children: ReactNode; wrap?: boolean }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-4 border-b border-line py-2.5 text-sm last:border-0">
      <dt className="truncate text-muted" title={label}>
        {label}
      </dt>
      <dd
        className={cn("min-w-0", wrap ? "break-words" : "truncate")}
        title={!wrap && (typeof children === "string" || typeof children === "number") ? String(children) : undefined}
      >
        {children}
      </dd>
    </div>
  );
}

/**
 * Text that never wraps: cut with "…" and shown in full on hover.
 * The default for names, descriptions and other user-supplied text.
 */
export function Ellipsis({
  children,
  title,
  className,
}: {
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      className={cn("block min-w-0 truncate", className)}
      title={title ?? (typeof children === "string" || typeof children === "number" ? String(children) : undefined)}
    >
      {children}
    </span>
  );
}

/** Layout rule: a page shows at most six tabs; the rest are entries of the "Others" menu after them. */
const MAIN_TABS = 6;
const TAB = "shrink-0 border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap";
const OTHERS = "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap";

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  /** Most used first: past the sixth, tabs go into the "Others" menu. */
  tabs: { id: T; label: string }[];
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const sizes = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Tabs shown before "Others": six at most, fewer when the row is too narrow for them, so it never scrolls
  // sideways. Measured on copies of the tabs and of the "Others" button; room is kept for its longest label
  // ("Others: <tab>"), so the tabs stay put when another one is opened.
  const [fit, setFit] = useState(() => Math.min(MAIN_TABS, tabs.length));
  const labels = tabs.map((t) => t.label).join("\n");
  useLayoutEffect(() => {
    const box = row.current;
    const copies = sizes.current;
    if (!box || !copies) return;
    const layout = () => {
      const room = box.clientWidth;
      if (!room) return; // not shown yet (a closed dialog, a hidden panel)
      const tab = [...copies.querySelectorAll<HTMLElement>("[data-tab]")].map((e) => e.offsetWidth);
      const more = [...copies.querySelectorAll<HTMLElement>("[data-others]")].map((e) => e.offsetWidth);
      const gap = parseFloat(getComputedStyle(copies).columnGap) || 0;
      const need = (n: number) =>
        tab.slice(0, n).reduce((a, b) => a + b, 0) + gap * (n - 1) + (n < tab.length ? gap + Math.max(more[0], ...more.slice(n + 1)) : 0);
      let n = Math.min(MAIN_TABS, tab.length);
      while (n > 1 && need(n) > room) n--;
      setFit(n);
    };
    layout();
    const watch = new ResizeObserver(layout);
    watch.observe(box);
    watch.observe(copies);
    return () => watch.disconnect();
  }, [labels]);
  const main = tabs.slice(0, fit);
  const others = tabs.slice(fit);
  // If even one tab and "Others" don't fit, the row scrolls: keep the current tab in view (e.g. opened by `?tab=`).
  useEffect(() => {
    const box = list.current;
    const el = box?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!box || !el) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < b.left || r.right > b.right) box.scrollLeft += r.left - b.left - (b.width - r.width) / 2;
  }, [value]);
  return (
    // The base line is an inset shadow rather than a border so the active tab's underline can cover it without
    // overflowing the container — overflow-x-auto would otherwise make that 1px overflow scroll vertically.
    <div ref={row} className={cn("relative flex min-w-0 shadow-[inset_0_-1px_0_var(--color-line)]", className)}>
      <div ref={list} role="tablist" className="flex min-w-0 gap-1 overflow-x-auto overflow-y-hidden">
        {main.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={value === t.id}
            onClick={() => onChange(t.id)}
            className={cn(TAB, "text-muted hover:text-ink", value === t.id ? "border-cable text-ink" : "border-transparent")}
          >
            {t.label}
          </button>
        ))}
      </div>
      {others.length > 0 && <OtherTabs tabs={others} value={value} onChange={onChange} />}
      <div ref={sizes} aria-hidden className="pointer-events-none invisible absolute top-0 left-0 flex h-0 w-max gap-1 overflow-hidden">
        {tabs.map((t) => (
          <span key={t.id} data-tab className={TAB}>
            {t.label}
          </span>
        ))}
        {[tr("Others"), ...tabs.map((t) => tr("Others: {tab}", { tab: t.label }))].map((l, i) => (
          <span key={i} data-others className={OTHERS}>
            {l}
            <Icon name="chevron-down" className="size-3.5" />
          </span>
        ))}
      </div>
    </div>
  );
}

/** "Others ▾" after the main tabs: a menu of the remaining ones. Names the open tab when it is one of them. */
function OtherTabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = tabs.find((t) => t.id === value);
  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
  useEffect(() => {
    if (!open) return;
    // Focus the open tab's entry (or the first) so the arrows and Enter work at once.
    const t = setTimeout(() => (menu.current?.querySelector<HTMLButtonElement>("[aria-current=true]") ?? items()[0])?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);
  const move = (d: number | "first" | "last") => {
    const all = items();
    if (!all.length) return;
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[d === "first" ? 0 : d === "last" ? all.length - 1 : (i + d + all.length) % all.length].focus();
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cn("ml-1", OTHERS, "text-muted hover:text-ink aria-expanded:text-ink", current ? "border-cable text-ink" : "border-transparent")}
      >
        {current ? tr("Others: {tab}", { tab: current.label }) : tr("Others")}
        <Icon name="chevron-down" className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")} />
      </button>
      <Floating anchor={btn.current} open={open} onClose={() => setOpen(false)} minWidth={200} maxHeight={440}>
        <div
          ref={menu}
          role="menu"
          aria-label={tr("Others")}
          className="overflow-y-auto p-1.5"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), move(1));
            else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
            else if (e.key === "Home") (e.preventDefault(), move("first"));
            else if (e.key === "End") (e.preventDefault(), move("last"));
            else if (e.key === "Tab") setOpen(false);
          }}
        >
          {tabs.map((t) => (
            <MenuItem
              key={t.id}
              role="menuitem"
              active={t.id === value}
              aria-current={t.id === value || undefined}
              onClick={() => {
                setOpen(false);
                onChange(t.id);
                btn.current?.focus();
              }}
            >
              <span className="min-w-0 flex-1">{t.label}</span>
              {t.id === value && <Icon name="check" className="size-3.5" />}
            </MenuItem>
          ))}
        </div>
      </Floating>
    </>
  );
}

/** Monospace id with click-to-select, for UUIDs. */
export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn("font-mono text-[12.5px] select-all", className)}>{children}</code>;
}
