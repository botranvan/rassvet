// Screenshots of docs/vcf/admin/10–14 (vCenter Servers and NSX Managers, lifecycle, SDDC Manager
// administration, VKS, VCF Operations). Needs fixtures/14-admin-lifecycle.mjs.
//   BASE=http://127.0.0.1:8095 node mock/vcf/shoot.mjs shots mock/vcf/shots/admin-10-14.mjs
export default async ({ open, settle, shot, BASE }) => {
  const { browser, page } = await open();
  const go = async (p, ms = 900) => {
    await page.goto(BASE + p);
    await settle(page, ms);
  };
  const dialog = "dialog[open]";
  const menu = async (row, item) => {
    await page.getByRole("button", { name: `Actions for ${row}` }).first().click();
    await page.getByRole("menuitem", { name: item }).click();
    await settle(page, 600);
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });

  // ------------------------------------------------------------ 10 vCenter Servers, NSX Managers, appliance
  await go("/admin/vcf/vcenters");
  await shot(page, "admin/10-vcenter-servers");
  await go("/admin/vcf/nsx-managers");
  await shot(page, "admin/10-nsx-managers");
  await go("/admin/vsphere/appliance");
  await shot(page, "admin/10-vcenter-appliance");
  await button("Edit").first().click();
  await settle(page, 400);
  await page.locator(dialog).getByLabel("Servers").fill("172.16.11.4, 172.16.11.5, 172.16.21.4");
  await shot(page, "admin/10-appliance-dns", { locator: dialog });
  await close();
  await button("Edit").nth(1).click();
  await settle(page, 400);
  await shot(page, "admin/10-appliance-time", { locator: dialog });
  await close();

  // ------------------------------------------------------------ 11 Lifecycle
  await go("/admin/vcf/bundles");
  await shot(page, "admin/11-bundles");
  // A bundle's name opens its page.
  await page.getByRole("link", { name: "NSX 9.0.2.0 upgrade bundle", exact: true }).click();
  await settle(page, 900);
  await page.mouse.move(1430, 890);
  await shot(page, "admin/11-bundle-details");
  await go("/admin/vcf/bundles");
  await menu("ESXi 9.0.2 upgrade bundle", "Download now");
  await shot(page, "admin/11-bundle-download", { locator: dialog });
  await close();

  await go("/admin/vcf/upgrades");
  await shot(page, "admin/11-upgrades");
  await menu("w01", "Run precheck");
  await settle(page, 800);
  await shot(page, "admin/11-precheck-checks", { locator: dialog });
  // Run checks opens the precheck's page, which follows the run.
  await page.getByRole("button", { name: "Run checks" }).click();
  await page.waitForURL(/\/admin\/vcf\/upgrades\/prechecks\//);
  await page.waitForTimeout(4500);
  await settle(page, 500);
  await page.mouse.move(1430, 890);
  await shot(page, "admin/11-precheck-result");
  await go("/admin/vcf/upgrades");
  await menu("w01", "Upgrade…");
  await page.getByRole("switch", { name: "Start now" }).click().catch(async () => page.getByText("Start now").click());
  await settle(page, 300);
  const dt = new Date(Date.now() + 3 * 86400_000);
  dt.setHours(22, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, "0");
  await page.locator("input[type=datetime-local]").fill(`${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T22:00`);
  await page.locator(dialog).getByText("Upgrade w01?").click();
  await shot(page, "admin/11-upgrade-dialog", { locator: dialog });
  await close();

  await go("/admin/vcf/cluster-images");
  await shot(page, "admin/11-cluster-images");
  await page.getByRole("button", { name: "Import from cluster" }).click();
  await settle(page, 500);
  await page.locator(`${dialog} [role=button], ${dialog} button`).filter({ hasText: /Select|Choose|—/ }).first().click().catch(() => {});
  await page.waitForTimeout(300);
  await page.getByRole("option", { name: /w01-cl02-gpu/ }).click().catch(() => {});
  await page.locator(dialog).getByLabel("Image name").fill("esxi-9.0.1-dell-r760-gpu-v2");
  await page.waitForTimeout(300);
  await shot(page, "admin/11-import-image", { locator: dialog });
  await close();

  // ------------------------------------------------------------ 12 SDDC Manager administration
  await go("/admin/vcf/licenses");
  await shot(page, "admin/12-license-keys");
  await page.getByRole("button", { name: "Add license key" }).click();
  await settle(page, 400);
  await page.locator(dialog).getByLabel("License key").fill("8K2PD-3M7QX-0W4LR-9N1HC-5TJ6A");
  await page.locator(dialog).getByLabel("Description").fill("vCenter Server Standard – w02");
  await shot(page, "admin/12-add-license-key", { locator: dialog });
  await close();

  await go("/admin/vcf/users");
  await shot(page, "admin/12-users");
  await page.getByRole("button", { name: "Add user or group" }).click();
  await settle(page, 500);
  await page.locator(dialog).getByLabel("User name").fill("backup-operator");
  await page.waitForTimeout(200);
  await shot(page, "admin/12-add-user", { locator: dialog });
  await close();

  await go("/admin/vcf/settings");
  await shot(page, "admin/12-settings");
  await button("Edit").first().click();
  await settle(page, 400);
  await shot(page, "admin/12-dns-servers", { locator: dialog });
  await close();
  await page.getByRole("button", { name: "Change account" }).click();
  await settle(page, 400);
  await page.locator(dialog).getByLabel("User").fill("vcf-depot@vcf.lab");
  await shot(page, "admin/12-depot-account", { locator: dialog });
  await close();

  await go("/admin/vcf/health");
  await shot(page, "admin/12-health-checks");
  await page.getByRole("button", { name: "Run health check" }).click();
  await settle(page, 400);
  await shot(page, "admin/12-run-health-check", { locator: dialog });
  await close();

  await go("/admin/vcf/tasks");
  await shot(page, "admin/12-sddc-tasks");
  // A task's name opens its page.
  await page.getByRole("link", { name: "Rotate passwords", exact: true }).first().click();
  await settle(page, 900);
  await page.mouse.move(1430, 890);
  await shot(page, "admin/12-task-details");
  await go("/admin/vcf/tasks");
  await menu("Rotate passwords", "Retry task");
  await shot(page, "admin/12-retry-task", { locator: dialog });
  await close();

  // ------------------------------------------------------------ 13 VKS
  await go("/ext/vks/supervisors");
  await shot(page, "admin/13-supervisors");
  await go("/ext/vks/namespaces");
  await shot(page, "admin/13-namespaces");
  await page.getByRole("button", { name: "Create namespace" }).click();
  await settle(page, 400);
  await page.locator(dialog).getByLabel("Name", { exact: true }).fill("team-payments");
  await page.locator(dialog).getByLabel("Description").fill("Payments team: VKS clusters for staging");
  await shot(page, "admin/13-create-namespace", { locator: dialog });
  await close();
  await menu("sandbox-01", "Delete namespace");
  await shot(page, "admin/13-delete-namespace", { locator: dialog });
  await close();

  // ------------------------------------------------------------ 14 VCF Operations
  // Taller window so every active alert row shows (the page scrolls inside the app shell).
  await page.setViewportSize({ width: 1440, height: 1180 });
  await go("/ext/vcf-operations/alerts", 1200);
  await shot(page, "admin/14-alerts");
  await page.setViewportSize({ width: 1440, height: 900 });
  // The alert opened under its row: description, symptoms, recommendations and notes.
  await page.getByRole("button", { name: "Show details of Host has lost connection to vCenter Server" }).first().click();
  await settle(page, 700);
  {
    const row = page.getByRole("button", { name: "Hide details of Host has lost connection to vCenter Server" }).first().locator("xpath=ancestor::tr[1]");
    const panel = row.locator("xpath=following-sibling::tr[1]");
    const a = await row.boundingBox();
    const b = await panel.boundingBox();
    await shot(page, "admin/14-alert-details", { clip: { x: a.x, y: a.y, width: a.width, height: b.y + b.height - a.y } });
  }
  await page.getByRole("button", { name: "Hide details of Host has lost connection to vCenter Server" }).first().click();
  await settle(page, 300);
  await menu("Datastore is running out of disk space", "Suspend");
  await page.locator(dialog).getByLabel("Minutes").fill("240");
  await shot(page, "admin/14-suspend-alert", { locator: dialog });
  await close();
  await page.getByRole("tab", { name: "Resource health" }).click().catch(async () => page.getByRole("button", { name: "Resource health" }).click());
  await settle(page, 800);
  await shot(page, "admin/14-resource-health");

  await browser.close();
};
