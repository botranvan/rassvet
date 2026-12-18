// Overview: summary, components (capabilities), the vCenters of the cloud, SDDC Manager lists.
import { domains, iso, nsxClusters, sddcClusters, sddcHosts, sddcManager, sddcVcenters, vcenters } from "../data.mjs";

export const sddcTasks = [
  { id: "task-1", name: "Commission host(s) to VMware Cloud Foundation", type: "HOST_COMMISSION", status: "SUCCESSFUL", creationTimestamp: iso(60 * 26), completionTimestamp: iso(60 * 25.5), isCancellable: false, isRetryable: false, resources: [{ resourceId: "host-w01-8", type: "ESXI", name: "w01-esx08.vcf.lab" }] },
  { id: "task-2", name: "Adding cluster w01-cl02-gpu to domain w01", type: "CLUSTER_CREATE", status: "SUCCESSFUL", creationTimestamp: iso(60 * 50), completionTimestamp: iso(60 * 48), isCancellable: false, isRetryable: false, resources: [{ resourceId: "cl-w01b", type: "CLUSTER", name: "w01-cl02-gpu" }] },
  { id: "task-3", name: "Rotate passwords", type: "PASSWORD_ROTATE", status: "FAILED", creationTimestamp: iso(60 * 5), completionTimestamp: iso(60 * 4.9), isCancellable: false, isRetryable: true, errors: [{ message: "Failed to connect to w01-esx07.vcf.lab: host not responding", errorCode: "PASSWORD_MANAGER_HOST_UNREACHABLE" }], subTasks: [{ name: "Rotate ESXi root password", description: "w01-esx07.vcf.lab", status: "FAILED" }, { name: "Rotate ESXi root password", description: "w01-esx06.vcf.lab", status: "SUCCESSFUL" }], resources: [{ resourceId: "host-w01-7", type: "ESXI", name: "w01-esx07.vcf.lab" }] },
  { id: "task-4", name: "Upgrade precheck of domain w01", type: "PRECHECK", status: "IN_PROGRESS", creationTimestamp: iso(4), isCancellable: true, isRetryable: false, subTasks: [{ name: "vCenter Server checks", status: "SUCCESSFUL" }, { name: "ESXi checks", status: "IN_PROGRESS" }] },
  { id: "task-5", name: "Configure backup settings", type: "BACKUP_CONFIG", status: "SUCCESSFUL", creationTimestamp: iso(60 * 24 * 3), completionTimestamp: iso(60 * 24 * 3 - 2) },
];

export default (r) => {
  r.get("/platform/summary", () => ({
    platform: "vcf",
    product: { name: `SDDC Manager ${sddcManager.fqdn}`, version: sddcManager.version, build: null },
    stats: [
      { id: "domains", label: "Workload domains", value: domains.length, detail: "1 management, 1 VI" },
      { id: "clusters", label: "Clusters", value: sddcClusters.length },
      { id: "hosts", label: "Hosts", value: sddcHosts.length, detail: `${sddcHosts.filter((h) => h.status === "ASSIGNED").length} assigned, ${sddcHosts.filter((h) => h.status !== "ASSIGNED").length} free` },
      { id: "vcenters", label: "vCenter Servers", value: sddcVcenters.length },
      { id: "nsx", label: "NSX Managers", value: nsxClusters.length },
    ],
    warnings: [],
    notes: [],
  }));

  // Same modules, states and wording as platform/capabilities.rs answers for a VCF cloud.
  r.get("/platform/capabilities", () => ({
    modules: [
      { id: "sddc_manager", label: "SDDC Manager", state: "ok", version: sddcManager.version, detail: sddcManager.fqdn },
      { id: "vcenter", label: "vCenter Server", state: "ok", version: "9.0.1", detail: "2 of 2 signed in", instances: vcenters.map((v) => ({ name: v.fqdn, state: "ok", version: "9.0.1" })) },
      { id: "vsan", label: "vSAN", state: "ok", detail: "4 vSAN datastores" },
      { id: "nsx", label: "NSX", state: "not_configured", detail: "2 NSX Manager clusters found; Rassvet doesn't connect to NSX Manager yet.", instances: nsxClusters.map((n) => ({ name: n.vipFqdn, state: "not_configured", version: n.version })) },
      { id: "operations", label: "VCF Operations", state: "not_configured", detail: "Rassvet has no VCF Operations connection for this cloud." },
      { id: "automation", label: "VCF Automation", state: "not_configured", detail: "Rassvet has no VCF Automation connection for this cloud." },
      { id: "vks", label: "vSphere Kubernetes Service", state: "ok", detail: "1 Supervisor" },
    ],
  }));

  r.get("/platform/vcenters", () => vcenters);

  const list = (rows) => () => ({ elements: rows, pageMetadata: { totalElements: rows.length } });
  r.get("/platform/vcf/sddc-managers", list([sddcManager]));
  r.get("/platform/vcf/domains", list(domains));
  r.get("/platform/vcf/domains/:id", ({ params }) => domains.find((d) => d.id === params.id));
  r.get("/platform/vcf/clusters", list(sddcClusters));
  r.get("/platform/vcf/clusters/:id", ({ params }) => sddcClusters.find((d) => d.id === params.id));
  r.get("/platform/vcf/hosts", ({ query }) => {
    const s = query.get("status");
    const rows = s ? sddcHosts.filter((h) => h.status === s) : sddcHosts;
    return { elements: rows };
  });
  r.get("/platform/vcf/hosts/:id", ({ params }) => sddcHosts.find((d) => d.id === params.id));
  r.get("/platform/vcf/vcenters", list(sddcVcenters));
  r.get("/platform/vcf/nsxt-clusters", list(nsxClusters));
  r.get("/platform/vcf/tasks", list(sddcTasks));
  r.get("/platform/vcf/tasks/:id", ({ params }) => sddcTasks.find((t) => t.id === params.id));
};
