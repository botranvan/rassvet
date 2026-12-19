import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { fmtBytes } from "@/lib/format";
import { tr } from "@/lib/i18n";
import { Button, Icon } from "./ui";

/**
 * Choose one file: drop it on the zone or use the button. Shows the chosen file's name and
 * size. Use it instead of a bare <input type="file">, whose look depends on the browser and
 * doesn't line up with the other fields of a form.
 */
export function FileDrop({
  id,
  file,
  onFile,
  accept,
  icon = "file",
  prompt = tr("Drop a file here, or choose one."),
  disabled,
}: {
  /** Put on the button, so a field's label focuses it. */
  id?: string;
  file: { name: string; size?: number } | null | undefined;
  onFile: (f: File) => void;
  /** As on <input type="file">; files dropped on the zone are not filtered. */
  accept?: string;
  icon?: string;
  prompt?: string;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        if (disabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f && !disabled) onFile(f);
      }}
      className={cn(
        "flex items-center gap-3 rounded-lg border border-dashed px-4 py-4 text-sm",
        over ? "border-cable bg-cable-soft/60" : "border-line",
        disabled && "opacity-60",
      )}
    >
      <Icon name={icon} className="size-6 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        {file ? (
          <>
            <p className="truncate font-medium" title={file.name}>
              {file.name}
            </p>
            {file.size !== undefined && <p className="text-xs text-muted">{fmtBytes(file.size)}</p>}
          </>
        ) : (
          <p className="text-muted">{prompt}</p>
        )}
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        tabIndex={-1}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          // Cleared, so choosing the same file again (after fixing it) is seen.
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
      <Button id={id} type="button" className="h-8 shrink-0" disabled={disabled} onClick={() => input.current?.click()}>
        {file ? tr("Change file") : tr("Choose file")}
      </Button>
    </div>
  );
}
