import { Card } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useSession } from "@/lib/session";

/**
 * Why change actions are off on this VMware cloud (`[[cloud]] read_only`, the default), or
 * `false` when changes are allowed. The server refuses changes either way; this only keeps
 * the pages from offering them.
 */
export function useReadOnly(): string | false {
  const s = useSession().data;
  return s?.read_only ? tr("This cloud is read-only in Rassvet") : false;
}

/** Shown in place of a page that only makes changes. */
export function ReadOnlyNotice() {
  return (
    <Card>
      <p className="text-sm font-medium">{tr("This cloud is read-only in Rassvet")}</p>
      <p className="mt-1 text-sm text-muted">{tr("An administrator can allow changes by setting read_only = false for this cloud in rassvet.toml.")}</p>
    </Card>
  );
}
