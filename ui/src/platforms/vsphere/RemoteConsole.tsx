/**
 * Consoles of a VM: in the page (noVNC over Rassvet's WebSocket to the VM's ESXi host) and in
 * VMware Remote Console (a `vmrc://` link).
 */
import type NoVncClient from "@novnc/novnc";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Button, Card, Icon } from "@/components/ui";
import { withCloud } from "@/lib/api";
import { cn } from "@/lib/utils";
import { tr } from "@/lib/i18n";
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

/** Shown when nothing on the computer took the `vmrc://` link: open the web console, or install VMRC. */
export function VmrcMissingDialog({ vm, onRetry, onWebConsole, onClose }: { vm: VmRef; onRetry: () => void; onWebConsole: () => void; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      title={tr("VMware Remote Console didn't open")}
      footer={
        <>
          <Button onClick={onRetry}>
            <Icon name="refresh" />
            {tr("Try again")}
          </Button>
          <Button variant="primary" onClick={onWebConsole} disabled={vm.power_state !== "POWERED_ON"}>
            <Icon name="monitor" />
            {tr("Open web console")}
          </Button>
        </>
      }
    >
      <p className="text-sm">{tr("No application on this computer seems to open vmrc:// links. The web console shows {name} here, with nothing to install.", { name: vm.name })}</p>
      <p className="text-sm">
        <a href={VMRC_DOWNLOAD} target="_blank" rel="noreferrer noopener" className="text-cable hover:underline">
          {tr("Install VMware Remote Console")}
        </a>
        {": "}
        {tr("from the Broadcom support portal (Windows, Linux) or the App Store (macOS). Then try again.")}
      </p>
      <p className="text-xs text-muted">{tr("If VMRC did open, close this message.")}</p>
    </Dialog>
  );
}

type ConsoleState = { kind: "connecting" | "connected" } | { kind: "ended"; reason: string };

/** The VM's console in the page, like the Console tab of OpenStack instances. */
export function VmConsolePanel({ vc, vm, name, on }: { vc: string; vm: string; name: string; on: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<NoVncClient>(null);
  const [state, setState] = useState<ConsoleState>({ kind: "connecting" });
  const [n, setN] = useState(0);

  useEffect(() => {
    if (!on) return;
    let gone = false;
    let client: NoVncClient | undefined;
    setState({ kind: "connecting" });
    // noVNC is only loaded with the first console.
    import("@novnc/novnc")
      .then(({ default: RFB }) => {
        if (gone || !screen.current) return;
        const path = withCloud(`/api/platform/vim/${encodeURIComponent(vc)}/vms/${encodeURIComponent(vm)}/console`);
        const socket = new WebSocket(`${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${path}`, ["binary"]);
        // The server tells why a console didn't open or ended in the close reason (noVNC drops it).
        socket.addEventListener("close", (e) => !gone && setState({ kind: "ended", reason: e.reason }));
        client = new RFB(screen.current, socket, { shared: true });
        client.scaleViewport = true;
        client.qualityLevel = 8;
        client.background = "#000";
        client.addEventListener("connect", () => {
          if (gone) return;
          setState({ kind: "connected" });
          client?.focus();
        });
        // Consoles are opened with a ticket, never a password.
        client.addEventListener("credentialsrequired", () => client?.disconnect());
        rfb.current = client;
      })
      .catch((e) => !gone && setState({ kind: "ended", reason: e instanceof Error ? e.message : String(e) }));
    return () => {
      gone = true;
      rfb.current = null;
      client?.disconnect();
    };
  }, [vc, vm, on, n]);

  if (!on)
    return (
      <Card>
        <p className="py-6 text-center text-sm text-muted">{tr("The console is available while the virtual machine is powered on.")}</p>
      </Card>
    );
  const connected = state.kind === "connected";
  const button = "inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-rack-2 hover:text-white disabled:opacity-40";
  return (
    <div className="overflow-hidden rounded-lg border border-rack-line bg-rack">
      <div className="flex flex-wrap items-center gap-2 border-b border-rack-line px-3 py-2 text-xs text-rack-dim">
        <Icon name="monitor" className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">{tr("Click inside the screen to type. If it stops responding, reconnect.")}</span>
        <button
          className={button}
          disabled={!connected}
          onClick={() => {
            rfb.current?.sendCtrlAltDel();
            rfb.current?.focus();
          }}
        >
          <Icon name="keyboard" className="size-3.5" />
          {tr("Send Ctrl+Alt+Del")}
        </button>
        <button className={button} onClick={() => setN(n + 1)}>
          <Icon name="refresh" className={cn("size-3.5", state.kind === "connecting" && "animate-spin")} />
          {tr("Reconnect")}
        </button>
        <button className={button} disabled={!connected} onClick={() => frame.current?.requestFullscreen?.().then(() => rfb.current?.focus())}>
          <Icon name="maximize" className="size-3.5" />
          {tr("Full screen")}
        </button>
      </div>
      <div ref={frame} className="relative h-[min(75vh,52rem)] min-h-[28rem] w-full bg-black">
        <div ref={screen} role="application" aria-label={tr("Console of {name}", { name })} className="size-full" />
        {!connected && (
          <div role={state.kind === "ended" ? "alert" : "status"} className="absolute inset-0 grid place-content-center gap-2 bg-black/80 px-6 text-center text-sm text-rack-dim">
            {state.kind === "ended" ? (
              <>
                <p className="text-white">{tr("The console is disconnected.")}</p>
                {state.reason && <p className="break-words">{state.reason}</p>}
              </>
            ) : (
              tr("Connecting…")
            )}
          </div>
        )}
      </div>
    </div>
  );
}
