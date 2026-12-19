// Workloads 01–04: one VM's details (vSphere Automation `vcenter/vm/<vm>/…`), its vim25 extras
// (`/platform/vim/<vc>/vms/<vm>/…`: snapshots, resources, notes, devices, encryption, question,
// compatibility, passthrough, screenshot), its events and performance, and the calls the VM
// actions and the create-VM wizard make.
//
// Shapes: the vSphere Automation REST API for /platform/vsphere/…, and the Rust types of
// crates/clients/vsphere (vim.rs, vm_devices.rs, …) for /platform/vim/…, as the UI reads them in
// ui/src/platforms/vsphere (VmDetail, VmSettings, VmDevices, VmSecurity, VmUpkeep, DirectPath …).
// Routes shared with other pages (content libraries, folders, tags, storage policies, key
// providers, roles, alarms, vim tasks) live in later fixture files.
import { createRequire } from "node:module";
import { GiB, findVm, inv, iso } from "../data.mjs";

let seq = 4000;
const task = () => ({ __status: 202, body: { task: `task-${++seq}` } });
const enc = (s) => String(s);

// ---------------------------------------------------------------- per-VM details

/** Extra, VM-specific facts (keyed "vc/vm") the shared inventory doesn't hold. */
const extra = {
  "w01-vc01/vm-201": { disks: [60], nets: ["seg-web"], tools: "CURRENT", hw: "vmx-21", snaps: 0 },
  "w01-vc01/vm-202": { disks: [60], nets: ["seg-web"], tools: "CURRENT", hw: "vmx-21" },
  "w01-vc01/vm-203": { disks: [80, 200], nets: ["seg-app"], tools: "SUPPORTED_OLD", hw: "vmx-20", serial: true },
  "w01-vc01/vm-204": { disks: [80, 200], nets: ["seg-app"], tools: "CURRENT", hw: "vmx-21" },
  "w01-vc01/vm-205": { disks: [100, 500, 200], nets: ["dvportgroup-54", "dvportgroup-50"], tools: "CURRENT", hw: "vmx-20", serial: true, cdIso: false, coresPerSocket: 4, hotAdd: true, reserve: true },
  "w01-vc01/vm-206": { disks: [100, 500, 200], nets: ["dvportgroup-54", "dvportgroup-50"], tools: "CURRENT", hw: "vmx-20", coresPerSocket: 4 },
  "w01-vc01/vm-207": { disks: [90], nets: ["dvportgroup-50"], tools: "SUPPORTED_OLD", hw: "vmx-19", encrypted: true, vtpm: true },
  "w01-vc01/vm-208": { disks: [120], nets: ["dvportgroup-53"], tools: "CURRENT", hw: "vmx-21" },
  "w01-vc01/vm-209": { disks: [200, 2048], nets: ["dvportgroup-53"], tools: "CURRENT", hw: "vmx-21", vgpu: true },
  "w01-vc01/vm-210": { disks: [200, 2048], nets: ["dvportgroup-53"], tools: "CURRENT", hw: "vmx-21", vgpu: true },
  "w01-vc01/vm-211": { disks: [80, 300], nets: ["dvportgroup-50"], tools: "CURRENT", hw: "vmx-21" },
  "w01-vc01/vm-212": { disks: [16], nets: ["network-60"], tools: "TOO_OLD_UNSUPPORTED", hw: "vmx-13", bios: true },
};
const key = (vc, vm) => `${vc}/${vm}`;
const facts = (vc, vm) => extra[key(vc, vm)] ?? { disks: [40], nets: [inv[vc]?.networks[0]?.network], tools: "CURRENT", hw: "vmx-21" };
const dsOf = (vc, vm) => (vc === "m01-vc01" ? "m01-cl01-ds-vsan01" : ["vm-209", "vm-210"].includes(vm) ? "w01-cl02-ds-vsan01" : "w01-cl01-ds-vsan01");
const uuid = (vc, vm, salt) => {
  const n = [...`${vc}${vm}${salt}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const h = (x, l) => ((x >>> 0).toString(16).padStart(8, "0") + "0000000000000000").slice(0, l);
  return `50${h(n, 6)}-${h(n * 7, 4)}-${h(n * 13, 4)}-${h(n * 17, 4)}-${h(n * 19, 8)}${h(n * 23, 4)}`;
};
const mac = (vm, i) => `00:50:56:${(0x80 + (Number(vm.replace(/\D/g, "")) % 64)).toString(16)}:${(0x10 + i).toString(16)}:${(Number(vm.replace(/\D/g, "")) % 256).toString(16).padStart(2, "0")}`;

/** Live device state (changed by the hardware dialogs), built on first read. */
const state = new Map();
function hw(vc, vm) {
  const k = key(vc, vm);
  if (state.has(k)) return state.get(k);
  const v = findVm(vc, vm);
  const f = facts(vc, vm);
  const ds = dsOf(vc, vm);
  const nets = inv[vc].networks;
  const s = {
    disks: Object.fromEntries(f.disks.map((g, i) => [String(2000 + i), { label: `Hard disk ${i + 1}`, type: "SCSI", scsi: { bus: 0, unit: i < 7 ? i : i + 1 }, capacity: g * GiB, backing: { type: "VMDK_FILE", vmdk_file: `[${ds}] ${v.name}/${v.name}${i ? `_${i}` : ""}.vmdk` } }])),
    nics: Object.fromEntries(
      f.nets.map((n, i) => {
        const net = nets.find((x) => x.network === n) ?? nets[0];
        const opaque = net.type === "OPAQUE_NETWORK";
        return [
          String(4000 + i),
          {
            label: `Network adapter ${i + 1}`,
            type: "VMXNET3",
            mac_type: "ASSIGNED",
            mac_address: mac(vm, i),
            pci_slot_number: 192 + i * 32,
            wake_on_lan_enabled: false,
            upt_compatibility_enabled: true,
            state: v.power_state === "POWERED_ON" ? "CONNECTED" : "NOT_CONNECTED",
            start_connected: true,
            allow_guest_control: true,
            backing: opaque
              ? { type: "OPAQUE_NETWORK", network: net.network, opaque_network_type: "nsx.LogicalSwitch", opaque_network_id: `${net.network}-0001`, network_name: net.name }
              : { type: net.type === "DISTRIBUTED_PORTGROUP" ? "DISTRIBUTED_PORTGROUP" : "STANDARD_PORTGROUP", network: net.network, network_name: net.name, distributed_switch_uuid: net.type === "DISTRIBUTED_PORTGROUP" ? "50 2f 7a 11 c4 3e 9b 02-8d 61 aa 3f 52 07 e1 9c" : undefined, distributed_port: net.type === "DISTRIBUTED_PORTGROUP" ? String(40 + i) : undefined, connection_cookie: 1840221 + i },
          },
        ];
      }),
    ),
    cdroms: {
      16000: {
        label: "CD/DVD drive 1",
        type: "SATA",
        sata: { bus: 0, unit: 0 },
        start_connected: false,
        allow_guest_control: true,
        state: "NOT_CONNECTED",
        backing: vm === "vm-212" ? { type: "ISO_FILE", iso_file: "[w01-nfs-iso] iso/ubuntu-22.04.4-live-server-amd64.iso" } : { type: "CLIENT_DEVICE", device_access_type: "PASSTHRU" },
      },
    },
    serial: f.serial
      ? {
          9000: { label: "Serial port 1", yield_on_poll: true, backing: { type: "NETWORK_SERVER", network_location: `telnet://:${2000 + Number(vm.replace(/\D/g, "")) % 100}`, no_rx_loss: false }, state: v.power_state === "POWERED_ON" ? "CONNECTED" : "NOT_CONNECTED", start_connected: true, allow_guest_control: false },
        }
      : {},
    cpu: { count: v.cpu_count, cores_per_socket: f.coresPerSocket ?? 1, hot_add_enabled: !!f.hotAdd, hot_remove_enabled: false },
    memory: { size_MiB: v.memory_size_MiB, hot_add_enabled: !!f.hotAdd },
    boot: { type: f.bios ? "BIOS" : "EFI", efi_legacy_boot: false, network_protocol: "IPV4", delay: f.bios ? 0 : 3000, retry: false, retry_delay: 10000, enter_setup_mode: false },
    bootOrder: f.bios ? [] : [{ type: "DISK", disks: ["2000"] }, { type: "CDROM" }],
    hwVersion: f.hw,
    upgradePolicy: "NEVER",
    scheduled: vm === "vm-203" ? { policy: "onSoftPowerOff", version: "vmx-21", status: "none" } : null,
    resources: {
      cpu: f.reserve ? { reservation: 4000, limit: -1, shares_level: "high", shares: 16000 } : { reservation: 0, limit: -1, shares_level: "normal", shares: v.cpu_count * 1000 },
      memory: f.reserve ? { reservation: 16384, limit: -1, shares_level: "high", shares: 655360 } : { reservation: 0, limit: -1, shares_level: "normal", shares: v.memory_size_MiB * 10 },
    },
    notes:
      vm === "vm-205"
        ? "PostgreSQL 16 primary for the order service.\nOwner: platform team · Change window: Sun 02:00–04:00\nDon't revert snapshots without stopping replication on db-02 first."
        : vm === "vm-212"
          ? "Left over from the 2024 test round. Check with the app team before deleting."
          : "",
    encrypted: !!f.encrypted,
    vtpm: f.vtpm ? 11000 : null,
    usb: vm === "vm-207" ? [{ key: 14000, label: "USB xHCI controller ", kind: "usb3" }] : [],
    vgpus: f.vgpu ? [{ key: 13000, label: "PCI device 0", kind: "grid_l40s-24q" }] : [],
    ft: "notConfigured",
    pci: vm === "vm-209" || vm === "vm-210" ? [{ key: 13100, label: "PCI device 1", kind: "dynamic", device: "0000:ca:00.0", allowed: ["Mellanox Technologies MT2910 Family [ConnectX-7]"], custom_label: "rdma-nic" }] : [],
    sriov: vm === "vm-210" ? [{ key: 13200, label: "SR-IOV network adapter 1", mac: "00:50:56:9a:3c:11", network: "app-vlan-210", physical_function: "0000:98:00.0", virtual_function: "0000:98:00.3", guest_mtu_change: false }] : [],
    policy: (() => {
      // Ids of the storage policies the vCenter lists (vcenter/storage/policies).
      const home = vc === "w01-vc01" ? "c4a7a3f1-1a7e-4b0c-9b3e-6f7e8d9c0a11" : "aa6d5a82-1c88-45da-85d3-3d74b91a5bad";
      const data = v.name.startsWith("db") ? "8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d42" : v.name.startsWith("ml") ? "8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d43" : vc === "w01-vc01" ? "8b1e2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d41" : home;
      return { vm_home: home, disks: Object.fromEntries(f.disks.map((_, i) => [String(2000 + i), i > 0 ? data : home])) };
    })(),
    customValues: vm === "vm-205" ? [{ key: 101, value: "platform-team" }, { key: 102, value: "CC-4410" }, { key: 103, value: "CHG-20431" }] : vm.match(/vm-20[1-4]/) ? [{ key: 101, value: "web-team" }, { key: 102, value: "CC-3120" }] : [],
  };
  state.set(k, s);
  return s;
}

/** Snapshot trees (vim `{current, tree}`). */
const snapTrees = {
  "w01-vc01/vm-205": {
    current: "snapshot-2051",
    tree: [
      {
        snapshot: "snapshot-2049", name: "before-pg16-upgrade", description: "Clean shutdown before the PostgreSQL 15 → 16 upgrade", create_time: iso(60 * 24 * 12), state: "poweredOff", quiesced: false,
        children: [
          { snapshot: "snapshot-2050", name: "pg16-upgraded", description: "After pg_upgrade, before re-enabling replication", create_time: iso(60 * 24 * 12 - 95), state: "poweredOn", quiesced: true, children: [] },
          { snapshot: "snapshot-2051", name: "pre-patch-2026-12", description: "Monthly OS patching (RHEL 9.5 kernel)", create_time: iso(60 * 26), state: "poweredOn", quiesced: true, children: [] },
        ],
      },
    ],
  },
  "w01-vc01/vm-203": { current: "snapshot-2031", tree: [{ snapshot: "snapshot-2031", name: "release-4.18", description: "Before deploying app release 4.18", create_time: iso(60 * 24 * 3), state: "poweredOn", quiesced: true, children: [] }] },
  "w01-vc01/vm-212": { current: "snapshot-2121", tree: [{ snapshot: "snapshot-2121", name: "base-install", description: "", create_time: iso(60 * 24 * 410), state: "poweredOff", quiesced: false, children: [] }] },
};
const snaps = (vc, vm) => (snapTrees[key(vc, vm)] ??= { current: null, tree: [] });
const walk = (list, f) => list.forEach((s) => (f(s), walk(s.children, f)));

/** Guest information reported by VMware Tools. */
const guestOf = (vc, vm) => {
  const v = findVm(vc, vm);
  const n = Number(vm.replace(/\D/g, ""));
  const base = vc === "m01-vc01" ? "172.16.11" : v.name.startsWith("web") ? "10.20.10" : v.name.startsWith("app") ? "10.20.20" : v.name.startsWith("db") ? "10.20.30" : "10.20.50";
  const os = {
    UBUNTU_64: ["LINUX", "Ubuntu Linux (64-bit)", "Ubuntu 24.04.1 LTS"],
    RHEL_9_64: ["LINUX", "Red Hat Enterprise Linux 9 (64-bit)", "Red Hat Enterprise Linux 9.5 (Plow)"],
    DEBIAN_12_64: ["LINUX", "Debian GNU/Linux 12 (64-bit)", "Debian GNU/Linux 12 (bookworm)"],
    WINDOWS_2019_SRV_NEXT: ["WINDOWS", "Microsoft Windows Server 2022 (64-bit)", "Microsoft Windows Server 2022 Standard"],
    VMWARE_PHOTON_64: ["LINUX", "VMware Photon OS (64-bit)", "VMware Photon OS 5.0"],
  }[v.guest_OS] ?? ["LINUX", "Other Linux (64-bit)", "Linux 6.1"];
  return { ip: `${base}.${10 + (n % 90)}`, family: os[0], name: os[1], full: os[2], host: v.name.startsWith("win") ? v.name.toUpperCase() : `${v.name}.apps.vcf.lab` };
};

// ---------------------------------------------------------------- events and performance

const eventsOf = (vc, vm) => {
  const v = findVm(vc, vm);
  const host = inv[vc].hosts.find((h) => h.host === v.host)?.name ?? "w01-esx01.vcf.lab";
  const dc = inv[vc].datacenters[0].name;
  const A = "VSPHERE.LOCAL\\Administrator";
  const list = [
    [3, "VmReconfiguredEvent", A, `Reconfigured ${v.name} on ${host} in ${dc}.  \n \nModified:  \n \nconfig.annotation: "…" -> "…"; \n\n Added:  \n \n Deleted:  \n \n`],
    [26 * 60 + 1, "TaskEvent", "VSPHERE.LOCAL\\svc-backup", `Task: Create virtual machine snapshot`],
    [26 * 60, "VmSnapshotCreatedEvent", "VSPHERE.LOCAL\\svc-backup", `Created snapshot pre-patch-2026-12 on ${v.name} on ${host} in ${dc}`],
    [26 * 60 + 40, "VmPoweredOnEvent", A, `${v.name} on ${host} in ${dc} is powered on`],
    [26 * 60 + 41, "VmStartingEvent", A, `${v.name} on ${host} in ${dc} is starting`],
    [26 * 60 + 55, "VmPoweredOffEvent", "VSPHERE.LOCAL\\ops-oncall", `${v.name} on ${host} in ${dc} is powered off`],
    [26 * 60 + 56, "VmGuestShutdownEvent", "VSPHERE.LOCAL\\ops-oncall", `Guest OS shut down for ${v.name} on ${host} in ${dc}`],
    [2 * 24 * 60, "VmMigratedEvent", null, `Migration of virtual machine ${v.name} from w01-esx03.vcf.lab, w01-cl01-ds-vsan01 to ${host}, w01-cl01-ds-vsan01 completed`],
    [2 * 24 * 60 + 1, "DrsVmMigratedEvent", null, `${v.name} on ${host} in ${dc} was migrated by DRS from w01-esx03.vcf.lab`],
    [5 * 24 * 60, "VmFailedToRebootGuestEvent", "VSPHERE.LOCAL\\ops-oncall", `${v.name} on ${host} in ${dc}: cannot reboot the guest OS. VMware Tools is not running.`],
    [5 * 24 * 60 + 30, "AlarmStatusChangedEvent", null, `Alarm 'Virtual machine memory usage' on ${v.name} changed from Gray to Green`],
    [12 * 24 * 60, "VmSnapshotCreatedEvent", A, `Created snapshot before-pg16-upgrade on ${v.name} on ${host} in ${dc}`],
    [30 * 24 * 60, "VmReconfiguredEvent", A, `Reconfigured ${v.name} on ${host} in ${dc}.  \n \nModified:  \n \nconfig.hardware.numCPU: 4 -> 8; \n\n config.hardware.memoryMB: 16384 -> 32768; \n\n`],
    [90 * 24 * 60, "VmCreatedEvent", A, `Created virtual machine ${v.name} on ${host} in ${dc}`],
  ];
  return list
    .sort((a, b) => a[0] - b[0])
    .map(([m, kind, user, message], i) => ({ key: 98000 - i * 7, kind, time: iso(m), user, message: message.split("  \n")[0] }));
};

function perfOf(vc, vm) {
  const v = findVm(vc, vm);
  if (v?.power_state !== "POWERED_ON") return { times: [], series: [] };
  const n = 180;
  const now = Math.floor(Date.now() / 20000) * 20000;
  const times = Array.from({ length: n }, (_, i) => new Date(now - (n - 1 - i) * 20000).toISOString());
  let seed = [...vm].reduce((a, c) => a + c.charCodeAt(0), 0);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const wave = (base, amp, noise, spike) => times.map((_, i) => {
    const s = spike && i > 120 && i < 138 ? spike : 0;
    return Math.max(0, +(base + amp * Math.sin(i / 14) + noise * (rnd() - 0.5) + s).toFixed(2));
  });
  return {
    times,
    series: [
      { metric: "cpu.usage.average", unit: "percent", values: wave(23, 7, 9, 38) },
      { metric: "mem.usage.average", unit: "percent", values: wave(41, 2, 2, 6) },
      { metric: "net.usage.average", unit: "kiloBytesPerSecond", values: wave(2400, 900, 1300, 6200).map(Math.round) },
      { metric: "disk.usage.average", unit: "kiloBytesPerSecond", values: wave(5200, 1800, 3000, 21000).map(Math.round) },
    ],
  };
}

// ---------------------------------------------------------------- console screenshot (PNG)

let pngCache = new Map();
async function consolePng(vc, vm) {
  const v = findVm(vc, vm);
  if (pngCache.has(vm)) return pngCache.get(vm);
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  const host = v.name;
  const lines = v.guest_OS?.startsWith("RHEL")
    ? [`Red Hat Enterprise Linux 9.5 (Plow)`, `Kernel 5.14.0-503.15.1.el9_5.x86_64 on an x86_64`, ``, `Activate the web console with: systemctl enable --now cockpit.socket`, ``, `${host} login: _`]
    : [`Ubuntu 24.04.1 LTS ${host} tty1`, ``, `${host} login: _`];
  await page.setContent(`<body style="margin:0;background:#000;color:#c8c8c8;font:16px/20px 'DejaVu Sans Mono',monospace;padding:8px 6px;white-space:pre">${lines.join("\n")}</body>`);
  const buf = await page.screenshot({ type: "png" });
  await browser.close();
  pngCache.set(vm, buf);
  return buf;
}

// ---------------------------------------------------------------- routes

export default (r, { fail }) => {
  const VM = "/platform/vsphere/:vc/vcenter/vm/:vm";
  const VIM = "/platform/vim/:vc/vms/:vm";
  const need = (h) => (ctx) => {
    const v = findVm(ctx.params.vc, ctx.params.vm);
    if (!v) return fail(404, `The virtual machine ${ctx.params.vm} doesn't exist.`, "NOT_FOUND");
    return h(ctx, v, hw(ctx.params.vc, ctx.params.vm));
  };
  const on = (v) => v.power_state === "POWERED_ON";

  // ---- vSphere Automation: VM info (Vm.Info)
  r.get(VM, need(({ params }, v, s) => ({
    name: v.name,
    guest_OS: v.guest_OS,
    power_state: v.power_state,
    identity: { name: v.name, instance_uuid: uuid(params.vc, params.vm, "i"), bios_uuid: uuid(params.vc, params.vm, "b") },
    instant_clone_frozen: false,
    hardware: { version: s.hwVersion.replace("vmx-", "VMX_"), upgrade_policy: s.upgradePolicy, upgrade_status: "NONE" },
    boot: { type: s.boot.type, efi_legacy_boot: false, network_protocol: "IPV4", delay: s.boot.delay, retry: false, retry_delay: 10000, enter_setup_mode: s.boot.enter_setup_mode },
    boot_devices: s.bootOrder,
    cpu: s.cpu,
    memory: s.memory,
    disks: s.disks,
    nics: s.nics,
    cdroms: s.cdroms,
    floppies: {},
    parallel_ports: {},
    serial_ports: s.serial,
    sata_adapters: { 15000: { label: "SATA controller 0", type: "AHCI", bus: 0, pci_slot_number: 33 } },
    scsi_adapters: { 1000: { label: "SCSI controller 0", type: "PVSCSI", scsi: { bus: 0, unit: 7 }, pci_slot_number: 160, sharing: "NONE" } },
    nvme_adapters: {},
  })));

  r.get(`${VM}/guest/identity`, need(({ params }, v) => {
    if (!on(v)) return fail(503, "VMware Tools is not running in the guest.", "SERVICE_UNAVAILABLE");
    const g = guestOf(params.vc, params.vm);
    return { name: g.name, family: g.family, full_name: { id: "vmsg.guestos.full", default_message: g.full, args: [] }, host_name: g.host, ip_address: g.ip };
  }));
  r.get(`${VM}/guest/networking/interfaces`, need(({ params }, v, s) => {
    if (!on(v)) return fail(503, "VMware Tools is not running in the guest.");
    const g = guestOf(params.vc, params.vm);
    return Object.entries(s.nics).map(([k, n], i) => ({
      mac_address: n.mac_address,
      nic: k,
      ip: { ip_addresses: [{ ip_address: i ? g.ip.replace(/^10\.20\.\d+/, "10.20.50") : g.ip, prefix_length: 24, state: "PREFERRED" }, { ip_address: `fe80::250:56ff:fe${n.mac_address.slice(9, 11)}:${n.mac_address.slice(12, 14)}${n.mac_address.slice(15)}`, prefix_length: 64, state: "UNKNOWN" }] },
    }));
  }));
  r.get(`${VM}/guest/local-filesystem`, need((_, v, s) => {
    if (!on(v)) return fail(503, "VMware Tools is not running in the guest.");
    const caps = Object.values(s.disks).map((d) => d.capacity);
    const out = { "/boot": { capacity: 1020 * 1024 ** 2, free_space: 640 * 1024 ** 2, filesystem: "xfs" }, "/": { capacity: caps[0] - 2 * GiB, free_space: Math.round((caps[0] - 2 * GiB) * 0.58), filesystem: "xfs" } };
    if (v.guest_OS?.startsWith("WINDOWS")) return { "C:\\": { capacity: caps[0] - 0.5 * GiB, free_space: Math.round(caps[0] * 0.44), filesystem: "NTFS" } };
    if (caps[1]) out[v.name.startsWith("db") ? "/var/lib/pgsql" : "/data"] = { capacity: caps[1] - GiB, free_space: Math.round(caps[1] * 0.27), filesystem: "xfs" };
    if (caps[2]) out[v.name.startsWith("db") ? "/var/lib/pgsql/wal" : "/data2"] = { capacity: caps[2] - GiB, free_space: Math.round(caps[2] * 0.81), filesystem: "xfs" };
    return out;
  }));
  r.get(`${VM}/tools`, need(({ params }, v) => {
    const st = facts(params.vc, params.vm).tools;
    return {
      auto_update_supported: true,
      install_attempt_count: 1,
      run_state: on(v) ? "RUNNING" : "NOT_RUNNING",
      version_status: st,
      version_number: st === "CURRENT" ? 12416 : st === "SUPPORTED_OLD" ? 12352 : 10346,
      version: st === "CURRENT" ? "12.5.0" : st === "SUPPORTED_OLD" ? "12.4.0" : "10.3.10",
      upgrade_policy: "MANUAL",
      install_type: v.guest_OS?.startsWith("WINDOWS") ? "MSI" : "OPEN_VM_TOOLS",
    };
  }));
  r.post(`${VM}/tools`, need(() => undefined));
  r.get(`${VM}/storage/policy`, need((_, __, s) => s.policy));
  r.patch(`${VM}/storage/policy`, need(({ body }, _, s) => {
    if (body?.vm_home?.policy) s.policy.vm_home = body.vm_home.policy;
    for (const [k, d] of Object.entries(body?.disks ?? {})) if (d?.policy) s.policy.disks[k] = d.policy;
    return undefined;
  }));

  // ---- hardware
  r.get(`${VM}/hardware/boot`, need((_, __, s) => s.boot));
  r.patch(`${VM}/hardware/boot`, need(({ body }, _, s) => void Object.assign(s.boot, body ?? {})));
  r.get(`${VM}/hardware/boot/device`, need((_, __, s) => s.bootOrder));
  r.put(`${VM}/hardware/boot/device`, need(({ body }, _, s) => void (s.bootOrder = body?.devices ?? [])));
  r.patch(`${VM}/hardware/cpu`, need(({ body }, v, s) => {
    Object.assign(s.cpu, body ?? {});
    if (body?.count) v.cpu_count = body.count;
  }));
  r.patch(`${VM}/hardware/memory`, need(({ body }, v, s) => {
    Object.assign(s.memory, body ?? {});
    if (body?.size_MiB) v.memory_size_MiB = body.size_MiB;
  }));
  r.post(`${VM}/hardware`, need(() => undefined)); // ?action=upgrade
  r.get(`${VM}/hardware/disk`, need((_, __, s) => Object.keys(s.disks).map((disk) => ({ disk }))));
  r.post(`${VM}/hardware/disk`, need(({ body, params }, v, s) => {
    const id = String(2000 + Object.keys(s.disks).length);
    const used = new Set(Object.values(s.disks).map((d) => d.scsi?.unit));
    const unit = [...Array(64).keys()].find((u) => u !== 7 && !used.has(u));
    s.disks[id] = { label: `Hard disk ${Object.keys(s.disks).length + 1}`, type: "SCSI", scsi: { bus: 0, unit }, capacity: body?.new_vmdk?.capacity ?? 10 * GiB, backing: { type: "VMDK_FILE", vmdk_file: `[${dsOf(params.vc, params.vm)}] ${v.name}/${v.name}_${Object.keys(s.disks).length}.vmdk` } };
    s.policy.disks[id] = s.policy.vm_home;
    return id;
  }));
  r.del(`${VM}/hardware/disk/:id`, need(({ params }, _, s) => void delete s.disks[params.id]));
  r.get(`${VM}/hardware/ethernet`, need((_, __, s) => Object.keys(s.nics).map((nic) => ({ nic }))));
  r.post(`${VM}/hardware/ethernet`, need(({ body, params }, v, s) => {
    const id = String(4000 + Object.keys(s.nics).length);
    const net = inv[params.vc].networks.find((n) => n.network === body?.backing?.network);
    s.nics[id] = { label: `Network adapter ${Object.keys(s.nics).length + 1}`, type: "VMXNET3", mac_address: mac(params.vm, Number(id) - 4000), state: on(v) ? "CONNECTED" : "NOT_CONNECTED", start_connected: true, backing: { ...body?.backing, network_name: net?.name } };
    return id;
  }));
  r.patch(`${VM}/hardware/ethernet/:id`, need(({ body, params }, _, s) => {
    const n = s.nics[params.id];
    if (!n) return fail(404, "no such adapter");
    const net = inv[params.vc].networks.find((x) => x.network === body?.backing?.network);
    if (body?.backing) n.backing = { ...body.backing, network_name: net?.name };
  }));
  r.post(`${VM}/hardware/ethernet/:id`, need(({ query, params }, _, s) => {
    const n = s.nics[params.id];
    if (n) n.state = query.get("action") === "connect" ? "CONNECTED" : "NOT_CONNECTED";
  }));
  r.del(`${VM}/hardware/ethernet/:id`, need(({ params }, _, s) => void delete s.nics[params.id]));
  r.patch(`${VM}/hardware/cdrom/:id`, need(({ body, params }, _, s) => {
    const c = s.cdroms[params.id];
    if (c && body?.backing) c.backing = body.backing.type === "CLIENT_DEVICE" ? { type: "CLIENT_DEVICE", device_access_type: "PASSTHRU" } : body.backing;
  }));
  r.post(`${VM}/hardware/cdrom/:id`, need(({ query, params }, _, s) => {
    const c = s.cdroms[params.id];
    if (c) c.state = query.get("action") === "connect" ? "CONNECTED" : "NOT_CONNECTED";
  }));
  r.del(`${VM}/hardware/cdrom/:id`, need(({ params }, _, s) => void delete s.cdroms[params.id]));
  r.get(`${VM}/hardware/serial`, need((_, __, s) => Object.keys(s.serial).map((port) => ({ port }))));
  r.get(`${VM}/hardware/serial/:port`, need(({ params }, _, s) => s.serial[params.port] ?? fail(404, "no such serial port")));
  r.post(`${VM}/hardware/serial`, need(({ body }, _, s) => {
    const id = String(9000 + Object.keys(s.serial).length);
    s.serial[id] = { label: `Serial port ${Object.keys(s.serial).length + 1}`, yield_on_poll: true, state: "NOT_CONNECTED", start_connected: true, allow_guest_control: false, ...body };
    return id;
  }));
  r.patch(`${VM}/hardware/serial/:port`, need(({ body, params }, _, s) => void Object.assign(s.serial[params.port] ?? {}, body ?? {})));
  r.post(`${VM}/hardware/serial/:port`, need(({ query, params }, _, s) => {
    const p = s.serial[params.port];
    if (p) p.state = query.get("action") === "connect" ? "CONNECTED" : "NOT_CONNECTED";
  }));
  r.del(`${VM}/hardware/serial/:port`, need(({ params }, _, s) => void delete s.serial[params.port]));

  // ---- power, console
  r.post(`${VM}/power`, need(({ query }, v) => {
    const a = query.get("action");
    if (a === "start") v.power_state = "POWERED_ON";
    else if (a === "stop") v.power_state = "POWERED_OFF";
    else if (a === "suspend") v.power_state = "SUSPENDED";
  }));
  r.post(`${VM}/guest/power`, need(({ query }, v) => {
    if (!on(v)) return fail(400, "VMware Tools is not running in the guest.", "NOT_ALLOWED_IN_CURRENT_STATE");
    if (query.get("action") === "shutdown") v.power_state = "POWERED_OFF";
  }));
  r.post(`${VM}/console/tickets`, need(({ params }) => ({ ticket: `vmrc://clone:cst-VCT-52d7a1f3-9b0e-4c21-8f55-${params.vm.replace(/\D/g, "").padStart(6, "0")}--tp-3C-9A-11@${params.vc}.vcf.lab/?moid=${params.vm}` })));

  // ---- clone, relocate, delete (VM actions)
  r.post("/platform/vsphere/:vc/vcenter/vm", ({ params, query, body }) => {
    const i = inv[params.vc];
    if (!i) return fail(404, "unknown vCenter");
    const id = `vm-${300 + i.vms.length}`;
    if (query.get("action") === "clone") {
      const src = findVm(params.vc, body?.source);
      i.vms.push({ ...src, vm: id, name: body?.name, power_state: body?.power_on ? "POWERED_ON" : "POWERED_OFF" });
      return id;
    }
    const g = body?.guest_OS ?? "OTHER_64";
    i.vms.push({ vm: id, name: body?.name ?? id, power_state: "POWERED_OFF", cpu_count: body?.cpu?.count ?? 1, memory_size_MiB: body?.memory?.size_MiB ?? 2048, guest_OS: g, host: i.hosts[0].host, folder: body?.placement?.folder });
    return id;
  });
  r.post(VM, need(({ query }) => (query.get("action") === "relocate" ? undefined : fail(400, "unknown action"))));
  r.del(VM, need(({ params }, v) => {
    if (on(v)) return fail(400, "The virtual machine is powered on.", "NOT_ALLOWED_IN_CURRENT_STATE");
    const i = inv[params.vc];
    i.vms.splice(i.vms.indexOf(v), 1);
  }));

  // ---- vim25: snapshots
  r.get(`${VIM}/snapshots`, need(({ params }) => snaps(params.vc, params.vm)));
  r.post(`${VIM}/snapshots`, need(({ params, body }, v) => {
    const t = snaps(params.vc, params.vm);
    const s = { snapshot: `snapshot-${++seq}`, name: body?.name ?? "snapshot", description: body?.description ?? "", create_time: iso(0), state: body?.memory ? "poweredOn" : v.power_state === "POWERED_ON" ? "poweredOn" : "poweredOff", quiesced: !!body?.quiesce, children: [] };
    let cur = null;
    walk(t.tree, (x) => x.snapshot === t.current && (cur = x));
    (cur ? cur.children : t.tree).push(s);
    t.current = s.snapshot;
    return task();
  }));
  r.del(`${VIM}/snapshots`, need(({ params }) => {
    snapTrees[key(params.vc, params.vm)] = { current: null, tree: [] };
    return task();
  }));
  r.post("/platform/vim/:vc/snapshots/:snap/revert", ({ params }) => {
    for (const [k, t] of Object.entries(snapTrees)) if (k.startsWith(params.vc)) walk(t.tree, (x) => x.snapshot === params.snap && (t.current = x.snapshot));
    return task();
  });
  r.del("/platform/vim/:vc/snapshots/:snap", ({ params }) => {
    const prune = (list) => list.flatMap((x) => (x.snapshot === params.snap ? x.children : [{ ...x, children: prune(x.children) }]));
    for (const [k, t] of Object.entries(snapTrees)) if (k.startsWith(params.vc)) t.tree = prune(t.tree);
    return task();
  });
  r.get(`${VIM}/consolidation`, need(({ params }) => ({ needed: params.vm === "vm-208" })));
  r.post(`${VIM}/consolidate`, need(() => task()));

  // ---- vim25: other VM operations
  r.post(`${VIM}/rename`, need(({ body }, v) => {
    if (body?.name) v.name = body.name;
    return task();
  }));
  r.post(`${VIM}/disks/:disk/extend`, need(({ params, body }, _, s) => {
    const d = s.disks[params.disk];
    if (!d) return fail(404, "no such disk");
    d.capacity = body?.capacity ?? d.capacity;
    return task();
  }));
  r.get(`${VIM}/resources`, need((_, __, s) => s.resources));
  r.post(`${VIM}/resources`, need(({ body }, _, s) => {
    Object.assign(s.resources, body ?? {});
    return task();
  }));
  r.get(`${VIM}/notes`, need((_, __, s) => ({ notes: s.notes })));
  r.post(`${VIM}/notes`, need(({ body }, _, s) => {
    s.notes = body?.notes ?? "";
    return task();
  }));
  r.get(`${VIM}/question`, need(() => null));
  r.post(`${VIM}/question`, need(() => undefined));
  r.get(`${VIM}/compatibility`, need((_, v, s) => {
    const all = [["vmx-19", "ESXi 7.0 U2 and later"], ["vmx-20", "ESXi 8.0 and later"], ["vmx-21", "ESXi 8.0 U2 and later"], ["vmx-22", "ESXi 9.0 and later"]];
    const at = all.findIndex(([k]) => k === s.hwVersion);
    const label = (all.find(([k]) => k === s.hwVersion) ?? [null, s.hwVersion === "vmx-13" ? "ESXi 6.5 and later" : null])[1];
    return {
      version: s.hwVersion,
      label,
      upgrades: all.slice(at + 1).map(([k, l]) => ({ key: k, label: l, default: k === "vmx-21" })),
      scheduled: s.scheduled,
      power_state: v.power_state === "POWERED_ON" ? "poweredOn" : v.power_state === "SUSPENDED" ? "suspended" : "poweredOff",
    };
  }));
  r.post(`${VIM}/compatibility/upgrade`, need(({ body }, _, s) => {
    s.hwVersion = body?.version ?? s.hwVersion;
    s.scheduled = null;
    return task();
  }));
  r.post(`${VIM}/compatibility/schedule`, need(({ body }, _, s) => {
    s.scheduled = body?.policy === "never" ? null : { policy: body?.policy, version: body?.version ?? null, status: "none" };
    return task();
  }));
  r.post(`${VIM}/unregister`, need(({ params }, v) => {
    const i = inv[params.vc];
    i.vms.splice(i.vms.indexOf(v), 1);
  }));
  r.get(`${VIM}/custom-values`, need((_, __, s) => s.customValues));
  r.post(`${VIM}/custom-values/:key`, need(({ params, body }, _, s) => {
    const k = Number(params.key);
    const x = s.customValues.find((c) => c.key === k);
    if (x) x.value = body?.value ?? "";
    else s.customValues.push({ key: k, value: body?.value ?? "" });
  }));

  // ---- vim25: devices, Fault Tolerance, encryption, vTPM, passthrough
  r.get(`${VIM}/devices`, need(({ params }, _, s) => ({
    fault_tolerance: s.ft,
    usb: s.usb,
    vgpus: s.vgpus,
    gpu_profiles: inv[params.vc].hosts.find((h) => h.host === findVm(params.vc, params.vm).host)?.cluster === "domain-c21" ? ["grid_l40s-4q", "grid_l40s-8q", "grid_l40s-12q", "grid_l40s-24q", "grid_l40s-48q"] : [],
  })));
  r.post(`${VIM}/devices/usb`, need((_, __, s) => {
    s.usb.push({ key: 14000, label: "USB xHCI controller ", kind: "usb3" });
    return task();
  }));
  r.post(`${VIM}/devices/vgpu`, need(({ body }, _, s) => {
    s.vgpus.push({ key: 13000 + s.vgpus.length, label: `PCI device ${s.vgpus.length}`, kind: body?.profile });
    return task();
  }));
  r.del(`${VIM}/devices/:key`, need(({ params }, _, s) => {
    s.usb = s.usb.filter((d) => String(d.key) !== params.key);
    s.vgpus = s.vgpus.filter((d) => String(d.key) !== params.key);
    return task();
  }));
  r.post(`${VIM}/fault-tolerance`, need((_, __, s) => {
    s.ft = "running";
    return task();
  }));
  r.del(`${VIM}/fault-tolerance`, need((_, __, s) => {
    s.ft = "notConfigured";
    return task();
  }));
  r.get(`${VIM}/screenshot`, need(async ({ params, res }) => {
    const png = await consolePng(params.vc, params.vm);
    res.writeHead(200, { "content-type": "image/png", "content-length": png.length });
    res.end(png);
  }));
  r.get(`${VIM}/encryption`, need(({ params }, _, s) => ({
    encrypted: s.encrypted,
    key_provider: s.encrypted ? "w01-nkp01" : null,
    disks: Object.entries(s.disks).map(([k, d]) => ({ key: Number(k), label: d.label, encrypted: s.encrypted })),
    vtpm: s.vtpm,
    firmware: s.boot.type === "EFI" ? "efi" : "bios",
    has_snapshots: snaps(params.vc, params.vm).tree.length > 0,
  })));
  r.post(`${VIM}/encryption`, need((_, __, s) => {
    s.encrypted = true;
    return task();
  }));
  r.del(`${VIM}/encryption`, need((_, __, s) => {
    s.encrypted = false;
    return task();
  }));
  r.post(`${VIM}/vtpm`, need((_, __, s) => {
    s.vtpm = 11000;
    s.encrypted = true;
    return task();
  }));
  r.del(`${VIM}/vtpm`, need((_, __, s) => {
    s.vtpm = null;
    return task();
  }));
  r.get(`${VIM}/pci-devices`, need((_, __, s) => s.pci));
  r.post(`${VIM}/pci-devices`, need(() => task()));
  r.del(`${VIM}/pci-devices/:key`, need(() => task()));
  r.get(`${VIM}/pci-options`, need(({ params }) => {
    const gpu = inv[params.vc].hosts.find((h) => h.host === findVm(params.vc, params.vm).host)?.cluster === "domain-c21";
    return gpu
      ? {
          direct: [{ id: "0000:ca:00.1", name: "MT2910 Family [ConnectX-7]", vendor: "Mellanox Technologies", ids: "15b3:1021" }],
          dynamic: [{ vendor_id: 0x15b3, device_id: 0x1021, vendor: "Mellanox Technologies", name: "MT2910 Family [ConnectX-7]", label: "rdma-nic" }],
        }
      : { direct: [], dynamic: [] };
  }));
  r.get(`${VIM}/sriov-nics`, need((_, __, s) => s.sriov));
  r.post(`${VIM}/sriov-nics`, need(() => task()));
  r.del(`${VIM}/sriov-nics/:key`, need(() => task()));
  r.get(`${VIM}/sriov-options`, need(({ params }) => {
    const gpu = inv[params.vc].hosts.find((h) => h.host === findVm(params.vc, params.vm).host)?.cluster === "domain-c21";
    return {
      functions: gpu ? [{ id: "0000:98:00.0", name: "Ethernet Controller E810-C for QSFP", vendor: "Intel(R)", pnic: "vmnic4" }, { id: "0000:98:00.1", name: "Ethernet Controller E810-C for QSFP", vendor: "Intel(R)", pnic: "vmnic5" }] : [],
      networks: inv[params.vc].networks
        .filter((n) => n.type !== "STANDARD_PORTGROUP" && !/vmotion|vsan/.test(n.name))
        .map((n) => ({ id: n.network, name: n.name, kind: n.type === "OPAQUE_NETWORK" ? "nsx" : "distributed", switch: "w01-cl01-vds01", segment: n.type === "OPAQUE_NETWORK" ? `${n.network}-0001` : "" })),
    };
  }));

  // ---- events and performance of a VM
  r.get("/platform/vim/:vc/events/VirtualMachine/:vm", ({ params }) => (findVm(params.vc, params.vm) ? eventsOf(params.vc, params.vm) : fail(404, "not found")));
  r.get("/platform/vim/:vc/perf/VirtualMachine/:vm", ({ params }) => (findVm(params.vc, params.vm) ? perfOf(params.vc, params.vm) : fail(404, "not found")));
};
