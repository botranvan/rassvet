// Screenshots of docs/vcf/admin/06–09: networking (pools, edges, NSX), roles and permissions,
// key providers, certificates / passwords / backups.
//   BASE=http://127.0.0.1:8094 node mock/vcf/shoot.mjs shots mock/vcf/shots/admin-06-09.mjs [only-prefix]
const DIALOG = "dialog[open]";

export default async ({ open, settle, shot, BASE }) => {
  const only = process.argv[4] ?? "";
  const { browser, page } = await open();
  const go = async (p, ms = 900) => {
    await page.goto(BASE + p);
    await settle(page, ms);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const fill = async (label, v) => page.getByLabel(label, { exact: true }).first().fill(v);
  /** Choose `option` in the Picker with this id or label. */
  const choose = async (picker, option) => {
    await picker.click();
    await page.getByRole("option", { name: option }).first().click();
    await settle(page, 400);
    await blur();
  };
  const rowMenu = async (row, item) => {
    await page.getByRole("button", { name: `Actions for ${row}`, exact: true }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await settle(page, 600);
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await settle(page, 300);
  };
  async function blur() {
    await page.evaluate(() => document.activeElement?.blur?.());
  }
  const want = (n) => n.startsWith(only);

  // ------------------------------------------------------------------ 06 networking
  if (want("06")) {
    await go("/admin/vcf/network-pools");
    await shot(page, "admin/06-network-pools");
    await button("Create network pool").click();
    await settle(page, 400);
    const d = page.locator(DIALOG).last();
    await fill("Name", "w02-np01");
    const vlan = d.getByLabel("VLAN ID");
    const sub = d.getByLabel("Subnet");
    const gw = d.getByLabel("Gateway");
    const st = d.getByLabel("Range start");
    const en = d.getByLabel("Range end");
    const vals = [["2312", "172.16.32.0", "172.16.32.1", "172.16.32.101", "172.16.32.132"], ["2313", "172.16.33.0", "172.16.33.1", "172.16.33.101", "172.16.33.132"]];
    for (let i = 0; i < 2; i++) {
      await vlan.nth(i).fill(vals[i][0]);
      await sub.nth(i).fill(vals[i][1]);
      await gw.nth(i).fill(vals[i][2]);
      await st.nth(i).fill(vals[i][3]);
      await en.nth(i).fill(vals[i][4]);
    }
    await shot(page, "admin/06-create-network-pool", { locator: DIALOG });
    await close();

    await go("/admin/vcf/edge-clusters");
    await shot(page, "admin/06-edge-clusters");
    await button("Create edge cluster").click();
    await settle(page, 500);
    await fill("Name", "w01-ec02");
    // The first edge node's fields (labels are exact: "peer" is also part of "peer ASN").
    const fs = page.locator("dialog[open] fieldset").first();
    const field = (t) => fs.getByLabel(t, { exact: true });
    await field("FQDN").fill("w01-en03.vcf.lab");
    await choose(fs.getByRole("button", { name: /cluster$/ }), "w01-cl01");
    for (const [t, v] of [["Management IP/prefix", "172.16.11.91/24"], ["Management gateway", "172.16.11.1"], ["TEP 1 IP/prefix", "172.16.25.11/24"], ["TEP 2 IP/prefix", "172.16.25.12/24"], ["TEP gateway", "172.16.25.1"], ["TEP VLAN", "2015"]]) await field(t).fill(v);
    for (const [i, vals] of [[0, ["2016", "172.16.26.2/24", "172.16.26.1", "65001"]], [1, ["2017", "172.16.27.2/24", "172.16.27.1", "65001"]]]) {
      const up = (what) => field(`Edge node 1 uplink ${i + 1} ${what}`);
      await up("VLAN").fill(vals[0]);
      await up("IP").fill(vals[1]);
      await up("peer").fill(vals[2]);
      await up("peer ASN").fill(vals[3]);
    }
    await blur();
    await shot(page, "admin/06-create-edge-cluster");
    await close();

    await go("/admin/vcf/nsx/segments");
    await choose(page.locator("#nsx-manager"), "w01-nsx.vcf.lab");
    await shot(page, "admin/06-nsx-segments");
    await button("New segment").click();
    await settle(page, 400);
    await fill("Name", "seg-api-tier");
    await choose(page.getByLabel("Connected gateway", { exact: true }), "w01-t1-apps");
    await fill("Gateway address", "10.10.50.1/24");
    await fill("DHCP ranges", "10.10.50.100-10.10.50.200");
    await shot(page, "admin/06-new-segment", { locator: DIALOG });
    await close();

    await go("/admin/vcf/nsx/gateways");
    await choose(page.locator("#nsx-manager"), "w01-nsx.vcf.lab");
    await shot(page, "admin/06-nsx-gateways");
    await button("New tier-1 gateway").click();
    await settle(page, 400);
    await fill("Name", "w01-t1-api");
    await choose(page.getByLabel("Edge cluster", { exact: true }), "w01-ec01");
    await shot(page, "admin/06-new-tier1-gateway", { locator: DIALOG });
    await close();

    await go("/admin/vcf/nsx/firewall");
    await choose(page.locator("#nsx-manager"), "w01-nsx.vcf.lab");
    await shot(page, "admin/06-nsx-firewall");
    // A policy's name opens its page with the rules.
    await page.getByRole("link", { name: "Three-tier app", exact: true }).click();
    await settle(page, 700);
    await page.mouse.move(1430, 890);
    await shot(page, "admin/06-nsx-firewall-policy");
    await button("New rule").click();
    await settle(page, 400);
    await fill("Name", "App to cache");
    const multi = async (label, option) => {
      await page.getByLabel(label, { exact: true }).click();
      await page.getByRole("option", { name: option }).first().click();
      await page.locator("dialog[open] h2").first().click();
      await settle(page, 200);
    };
    await multi("Sources", "app-servers");
    await multi("Destinations", "cache-servers");
    await multi("Services", "Redis (TCP 6379)");
    await blur();
    await shot(page, "admin/06-new-firewall-rule", { locator: DIALOG });
    await close();
  }

  // ------------------------------------------------------------------ 07 roles and permissions
  if (want("07")) {
    await go("/admin/vsphere/roles");
    await page.getByPlaceholder("Filter").fill("w01");
    await page.getByRole("columnheader", { name: "ID" }).getByRole("button").click();
    await page.getByRole("columnheader", { name: "ID" }).getByRole("button").click();
    await settle(page, 400);
    await shot(page, "admin/07-vcenter-roles");
    await rowMenu("VM Operator", "Edit");
    await page.getByLabel("Search privileges").fill("VirtualMachine.Interact");
    await settle(page, 300);
    await shot(page, "admin/07-edit-role", { locator: DIALOG });
    await close();
    // A role's name opens its page: details and the privileges it holds.
    await page.getByRole("link", { name: "VM Operator", exact: true }).first().click();
    await settle(page, 900);
    await page.mouse.move(1430, 890);
    await shot(page, "admin/07-role-page");

    // ⋮ → Permissions opens the cluster page on its Permissions tab.
    await go("/admin/vsphere/clusters");
    await rowMenu("w01-cl01", "Permissions");
    await page.mouse.move(1430, 890);
    await settle(page, 500);
    await shot(page, "admin/07-permissions");
    await button("Add permission").click();
    await settle(page, 400);
    await fill("User or group", "VCF.LAB\\db-admins");
    await page.getByRole("switch", { name: "This is a group" }).click().catch(() => page.getByText("This is a group").click());
    await choose(page.getByLabel("Role", { exact: true }), "App team - VM admin");
    await shot(page, "admin/07-add-permission", { locator: DIALOG });
    await close();
    // A permission set here opens from its name.
    await button("svc-backup").click();
    await settle(page, 400);
    await choose(page.getByLabel("Role", { exact: true }), "Read-only");
    await shot(page, "admin/07-change-role", { locator: DIALOG });
    await close();
  }

  // ------------------------------------------------------------------ 08 key providers
  if (want("08")) {
    await go("/admin/vsphere/key-providers");
    await choose(page.locator("#vc-kms-vc"), "w01");
    await shot(page, "admin/08-key-providers");
    // ⋮ → KMIP servers and trust opens the provider's page on its KMIP servers tab.
    await rowMenu("kmip-hsm01", "KMIP servers and trust");
    await settle(page, 700);
    await page.getByRole("button", { name: "Show details of kms-b", exact: true }).click();
    await settle(page, 400);
    await page.mouse.move(1430, 890);
    await shot(page, "admin/08-kmip-servers-and-trust");
    await rowMenu("kms-b", "Trust its certificate…");
    await settle(page, 600);
    await shot(page, "admin/08-trust-kmip-certificate", { locator: DIALOG });
    await close();
    await go("/admin/vsphere/key-providers");
    await choose(page.locator("#vc-kms-vc"), "w01");
    await rowMenu("w01-nkp-tpm", "Back up…");
    await fill("Password", "Backup-Pass-2026!");
    await fill("Repeat the password", "Backup-Pass-2026!");
    await blur();
    await shot(page, "admin/08-back-up-native-provider", { locator: DIALOG });
    await close();
  }

  // ------------------------------------------------------------------ 09 certificates, passwords, backups
  if (want("09")) {
    await go("/admin/vcf/certificates");
    await choose(page.getByLabel("Workload domain", { exact: true }), "w01");
    await shot(page, "admin/09-sddc-certificates");
    await page.getByRole("tab", { name: "Certificate authority", exact: true }).click();
    await settle(page, 600);
    await page.mouse.move(1430, 890);
    await shot(page, "admin/09-certificate-authority");
    await page.getByRole("tab", { name: "CSRs", exact: true }).click();
    await settle(page, 600);
    await button("Generate CSRs").click();
    await settle(page, 400);
    for (const [l, v] of [["Country (2 letters)", "US"], ["State", "CA"], ["Locality", "Springfield"], ["Organization", "VCF Lab"], ["Organizational unit", "Platform"]]) await fill(l, v);
    await shot(page, "admin/09-generate-csrs", { locator: DIALOG });
    await close();

    await go("/admin/vsphere/certificates");
    await choose(page.locator("#vc-cert-vc"), "w01");
    await shot(page, "admin/09-vcenter-certificates");
    await button("Renew").click();
    await settle(page, 400);
    await shot(page, "admin/09-renew-machine-ssl", { locator: DIALOG });
    await close();

    await go("/admin/vcf/passwords");
    await choose(page.getByLabel("Component type", { exact: true }), "ESXi");
    for (const n of [1, 2, 3, 4]) await page.getByRole("checkbox", { name: `Select root @ w01-esx0${n}.vcf.lab` }).check();
    await settle(page, 300);
    await shot(page, "admin/09-passwords");
    await page.getByRole("button", { name: /Auto-rotate/ }).first().click();
    await settle(page, 500);
    await shot(page, "admin/09-auto-rotate", { locator: DIALOG });
    await close();

    await go("/admin/vcf/backups");
    await shot(page, "admin/09-backups");
    await button("Edit schedule").click();
    await settle(page, 400);
    await shot(page, "admin/09-backup-schedule", { locator: DIALOG });
    await close();
  }
  await browser.close();
};
