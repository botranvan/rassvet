// Screenshots of docs/vcf/admin/01–05: configuration and access (Rassvet roles), workload
// domains / clusters / hosts in SDDC Manager, vCenter clusters, ESXi hosts, resource pools and
// datastore clusters. Needs fixtures/12-admin-inventory.mjs.
//   BASE=http://127.0.0.1:8093 node mock/vcf/shoot.mjs shots mock/vcf/shots/admin-01-05.mjs [only-prefix]
const DIALOG = "dialog[open]";

export default async ({ open, settle, shot, BASE }) => {
  const only = process.argv[4] ?? "";
  const want = (n) => n.startsWith(only);
  const { browser, page } = await open();
  const go = async (p, ms = 900) => {
    await page.goto(BASE + p);
    await settle(page, ms);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dlg = () => page.locator(DIALOG).last();
  /** Choose `option` in a Picker. */
  const choose = async (picker, option) => {
    await picker.click();
    await page.getByRole("option", { name: option }).first().click();
    await settle(page, 300);
  };
  const rowMenu = async (row, item) => {
    await page.getByRole("button", { name: `Actions for ${row}`, exact: true }).first().click();
    await page.getByRole("menuitem", { name: item }).click();
    await settle(page, 700);
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await settle(page, 300);
  };
  const role = async (r) => page.request.post(`${BASE}/api/__role/${r}`);

  try {
    // ------------------------------------------------------------------ 01 configuration and access
    if (want("01")) {
      // Sign-in refused by [cloud.access] (role "none"): answered like the server does.
      const ctx2 = await open({ signedIn: false });
      const p2 = ctx2.page;
      await p2.route("**/api/auth/login", (route) =>
        route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { message: "VCF Lab is not open to this account in Rassvet" } }) }),
      );
      await p2.goto(BASE + "/login");
      await settle(p2, 800);
      await p2.getByText("VMware Cloud Foundation", { exact: true }).click();
      await settle(p2, 500);
      await p2.getByLabel("Username").fill("contractor01@vsphere.local");
      await p2.getByLabel("Password").fill("example-password");
      await p2.getByRole("button", { name: "Sign in", exact: true }).click();
      await settle(p2, 800);
      await shot(p2, "admin/01-sign-in-refused");
      await ctx2.browser.close();

      await role("viewer");
      await go("/vcf/clusters");
      await page.getByRole("button", { name: "Account", exact: true }).click();
      await settle(page, 400);
      await shot(page, "admin/01-viewer-role");
      await close();

      // A change refused for an operator (answered like the server's role check does).
      await role("operator");
      await page.route("**/api/platform/vim/*/clusters/*/settings", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: { message: "your Rassvet role on this cloud is operator: this change needs the admin role" } }) })
          : route.fallback(),
      );
      await go("/vsphere/clusters");
      await rowMenu("w01-cl01", "Edit HA and DRS");
      await choose(dlg().getByLabel("DRS automation level"), "Partially automated");
      await button("Save").click();
      await settle(page, 800);
      await shot(page, "admin/01-operator-refused");
      await close();
      await page.unroute("**/api/platform/vim/*/clusters/*/settings");
      await role("admin");
    }

    // ------------------------------------------------------------------ 02 workload domains
    if (want("02")) {
      await go("/vcf/domains");
      await shot(page, "admin/02-workload-domains");

      await go("/vcf/hosts");
      await shot(page, "admin/02-hosts");
      await button("Commission hosts").click();
      await settle(page, 600);
      await choose(dlg().getByLabel("Network pool"), "w01-np01");
      await choose(dlg().getByLabel("Storage type"), "vSAN ESA");
      await dlg().getByLabel("Host FQDN").last().fill("w01-esx10.vcf.lab");
      await dlg().getByLabel("Password").last().fill("example-password");
      await button("Add a host").click();
      await dlg().getByLabel("Host FQDN").last().fill("w01-esx11.vcf.lab");
      await settle(page, 300);
      await shot(page, "admin/02-commission-hosts", { locator: DIALOG });
      await close();

      await go("/vcf/domains");
      await button("Create workload domain").click();
      await settle(page, 600);
      const d = dlg();
      await d.getByLabel("Domain name").fill("w02");
      await d.getByLabel("Gateway").fill("172.16.11.253");
      const appl = [
        ["vCenter Server", "w02-vc01", "w02-vc01.vcf.lab", "172.16.11.64"],
        ["NSX VIP", null, "w02-nsx.vcf.lab", "172.16.11.85"],
        ["NSX Manager 1", "w02-nsx01", "w02-nsx01.vcf.lab", "172.16.11.86"],
        ["NSX Manager 2", "w02-nsx02", "w02-nsx02.vcf.lab", "172.16.11.87"],
        ["NSX Manager 3", "w02-nsx03", "w02-nsx03.vcf.lab", "172.16.11.88"],
      ];
      for (const [what, vm, fqdn, ip] of appl) {
        if (vm) await d.getByLabel(`${what} VM name`).fill(vm).catch(() => {});
        await d.getByLabel(`${what} FQDN`).fill(fqdn).catch(() => {});
        await d.getByLabel(`${what} IP address`).fill(ip).catch(() => {});
      }
      await d.getByLabel("Datacenter name").fill("w02-dc01").catch(() => {});
      await d.getByLabel("NSX host overlay VLAN").fill("2234").catch(() => {});
      await d.getByLabel("Domain name").focus();
      await d.locator("form, div").first().evaluate(() => document.querySelectorAll("dialog[open] *").forEach((e) => e.scrollTop > 0 && (e.scrollTop = 0)));
      await settle(page, 300);
      await shot(page, "admin/02-create-workload-domain", { locator: DIALOG });
      await close();

      await go("/vcf/clusters");
      await shot(page, "admin/02-clusters");
      await rowMenu("w01-cl01", "Add hosts");
      await dlg().getByText("w01-esx08.vcf.lab").click();
      await dlg().getByText("w01-esx09.vcf.lab").click();
      await button("Validate and add").click();
      await page.waitForTimeout(2500);
      await settle(page, 600);
      await shot(page, "admin/02-add-hosts-validation", { locator: DIALOG });
      await close();
    }

    // ------------------------------------------------------------------ 03 vCenter clusters
    if (want("03")) {
      await go("/vsphere/clusters");
      await shot(page, "admin/03-clusters");
      await rowMenu("w01-cl01", "Edit HA and DRS");
      await shot(page, "admin/03-ha-drs", { locator: DIALOG });
      await close();
      await rowMenu("w01-cl01", "DRS rules");
      await settle(page, 500);
      await shot(page, "admin/03-drs-rules", { locator: DIALOG });
      await close();

      await go("/vsphere/clusters/w01-vc01/domain-c20");
      await page.getByRole("tab", { name: "vSAN" }).click();
      await settle(page, 800);
      await shot(page, "admin/03-cluster-vsan");
      await page.getByRole("tab", { name: "Image and updates" }).click();
      await settle(page, 800);
      await shot(page, "admin/03-cluster-image");
    }

    // ------------------------------------------------------------------ 04 ESXi hosts
    if (want("04")) {
      await go("/vsphere/hosts");
      await shot(page, "admin/04-hosts");
      await rowMenu("w01-esx01.vcf.lab", "Enter maintenance mode");
      await settle(page, 1200);
      await shot(page, "admin/04-enter-maintenance", { locator: DIALOG });
      await close();

      await go("/vsphere/hosts/w01-vc01/host-21");
      await shot(page, "admin/04-host-overview");
      await page.getByRole("tab", { name: /^Services/ }).click();
      await settle(page, 400);
      await shot(page, "admin/04-host-services");
      await page.getByRole("tab", { name: "Networking" }).click();
      await settle(page, 700);
      await page.locator("main").evaluate((m) => (m.scrollTop = 470));
      await settle(page, 300);
      await shot(page, "admin/04-host-networking");
      await page.getByRole("tab", { name: "PCI devices" }).click();
      await settle(page, 700);
      await shot(page, "admin/04-host-pci-devices");
      await page.getByRole("tab", { name: "Performance" }).click();
      await settle(page, 1200);
      await shot(page, "admin/04-host-performance");
    }

    // ------------------------------------------------------------------ 05 resource pools, datastore clusters
    if (want("05")) {
      await go("/vsphere/resource-pools");
      await shot(page, "admin/05-resource-pools");
      await rowMenu("rp-test", "Edit resource allocation");
      await settle(page, 600);
      await shot(page, "admin/05-resource-allocation", { locator: DIALOG });
      await close();

      await go("/vsphere/datastore-clusters");
      await shot(page, "admin/05-datastore-clusters");
      await button("New datastore cluster").click();
      await settle(page, 600);
      await choose(dlg().getByLabel("vCenter Server").or(dlg().getByLabel("Workload domain")).first(), "w01").catch(() => {});
      await dlg().getByLabel("Name", { exact: true }).fill("w01-dsc-tier1");
      await settle(page, 300);
      await shot(page, "admin/05-new-datastore-cluster", { locator: DIALOG });
      await close();
    }
  } finally {
    await role("admin");
    await browser.close();
  }
};
