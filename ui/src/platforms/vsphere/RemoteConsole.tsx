import { Dialog } from "@/components/Dialog";
import { Button, Icon } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { useVcenters } from "./api";
import type { VmRef } from "./vmActions";

/** Broadcom's article on where to download VMRC (the downloads need a Broadcom account). */
const VMRC_DOWNLOAD = "https://knowledge.broadcom.com/external/article/368995/download-vmware-remote-console-vmrc.html";

/**
 * Follows a `vmrc://` link; answers whether an application seems to have taken it. Browsers don't
 * report a scheme without a handler, but the page loses focus when one opens (or the browser asks).
 */
export function openVmrc(link: string, waitMs = 2500): Promise<boolean> {
  return new Promise((done) => {
    const end = (opened: boolean) => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", taken);
      done(opened);
    };
    const taken = () => end(true);
    const timer = window.setTimeout(() => end(!document.hasFocus()), waitMs);
    window.addEventListener("blur", taken);
    window.location.href = link;
  });
}

/** Shown when nothing on the computer took the `vmrc://` link: install VMRC, or see the console without it. */
export function VmrcMissingDialog({ vm, onRetry, onScreenshot, onClose }: { vm: VmRef; onRetry: () => void; onScreenshot: () => void; onClose: () => void }) {
  const fqdn = useVcenters().data?.find((v) => v.id === vm.vc)?.fqdn;
  const link = "text-cable hover:underline";
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("VMware Remote Console didn't open")}
      footer={
        <>
          <Button onClick={onScreenshot} disabled={vm.power_state !== "POWERED_ON"}>
            <Icon name="camera" />
            {tr("Console screenshot")}
          </Button>
          <Button variant="primary" onClick={onRetry}>
            <Icon name="refresh" />
            {tr("Try again")}
          </Button>
        </>
      }
    >
      <p className="text-sm">{tr("The console of {name} opens in VMware Remote Console (VMRC), and no application on this computer seems to open vmrc:// links.", { name: vm.name })}</p>
      <ul className="list-disc space-y-2 pl-5 text-sm">
        <li>
          <a href={VMRC_DOWNLOAD} target="_blank" rel="noreferrer noopener" className={link}>
            {tr("Install VMware Remote Console")}
          </a>
          {": "}
          {tr("from the Broadcom support portal (Windows, Linux) or the App Store (macOS). Then try again.")}
        </li>
        {fqdn && (
          <li>
            <a href={`https://${fqdn}/ui/`} target="_blank" rel="noreferrer noopener" className={link}>
              {tr("Open the vSphere Client")}
            </a>
            {": "}
            {tr("sign in, find the virtual machine and choose Launch Web Console. Nothing to install.")}
          </li>
        )}
      </ul>
      <p className="text-xs text-muted">{tr("If VMRC did open, close this message.")}</p>
    </Dialog>
  );
}
