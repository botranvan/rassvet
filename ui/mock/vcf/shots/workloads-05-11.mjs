// Screenshots of docs/vcf/workloads/05–11 (templates and libraries, customization specs, folders and
// tags, datastores and policies, VM networks, snapshots and scheduled tasks, alarms and tasks).
//   PORT=8092 node mock/vcf/server.mjs &
//   BASE=http://127.0.0.1:8092 node mock/vcf/shoot.mjs shots mock/vcf/shots/workloads-05-11.mjs [05|06 …]
const only = process.argv.slice(4);
const want = (p) => !only.length || only.includes(p);

export default async ({ open, settle, shot, BASE }) => {
  const dialog = "dialog[open]";
  const go = async (page, path, ms = 1200) => {
    await page.goto(BASE + path);
    await settle(page, ms);
  };
  const esc = async (page) => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  };
  const button = async (page, name) => {
    await page.getByRole("button", { name, exact: true }).first().click();
    await settle(page, 800);
  };
  /** Opens the ⋮ menu of a table row (by its label) and picks an item. */
  const rowMenu = async (page, row, item) => {
    const re = new RegExp(`^Actions for ${row.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    await page.getByRole("button", { name: re }).first().click();
    await page.waitForTimeout(300);
    if (item) {
      await page.getByRole("menuitem", { name: item }).first().click();
      await settle(page, 900);
    }
  };
  /** Opens a tab; past the sixth, tabs are entries of the "Others" menu. */
  const tab = async (page, name) => {
    const t = page.getByRole("tab", { name });
    if (await t.count()) await t.first().click();
    else {
      await page.getByRole("button", { name: /^Others/ }).first().click();
      await page.waitForTimeout(300);
      await page.getByRole("menuitem", { name }).first().click();
    }
    await settle(page, 900);
  };
  /** Opens a Picker (combobox) by label and picks an option. */
  const pick = async (page, label, option) => {
    await page.locator(dialog).getByLabel(label, { exact: true }).first().click();
    await page.waitForTimeout(250);
    await page.getByRole("option", { name: option }).first().click();
    await page.waitForTimeout(250);
  };

  const { browser, page } = await open();

  // ------------------------------------------------------------ 05 templates and content libraries
  if (want("05")) {
    await go(page, "/vsphere/templates");
    await shot(page, "workloads/05-templates");
    await tab(page, "Content libraries");
    await shot(page, "workloads/05-libraries");
    await button(page, "Create content library");
    await pick(page, "Workload domain", "w01");
    await settle(page, 500);
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("w01-golden-images");
    await page.locator(dialog).getByLabel("Description", { exact: true }).fill("Golden templates for the app teams");
    await shot(page, "workloads/05-create-library", { locator: dialog });
    await esc(page);
    // A library's own page, on its Items tab.
    await page.getByRole("link", { name: "w01-content-library", exact: true }).first().click();
    await settle(page, 1200);
    await tab(page, /^Items/);
    await shot(page, "workloads/05-library-page");
    await go(page, "/vsphere/templates");
    await button(page, "Import from URL");
    await pick(page, "vCenter Server", "w01");
    await settle(page, 500);
    await page.locator(dialog).getByLabel("URL", { exact: true }).fill("https://repo.vcf.lab/appliances/nginx-gateway-1.6.ova");
    await page.locator(dialog).getByLabel("Description", { exact: true }).fill("Ingress gateway appliance");
    await page.waitForTimeout(300);
    await shot(page, "workloads/05-import-url", { locator: dialog });
    await page.locator(dialog).getByRole("button", { name: "Start import" }).click();
    await settle(page, 1500);
    await esc(page);
    await settle(page, 3500);
    await shot(page, "workloads/05-imports");
    await tab(page, "vCenter templates");
    await shot(page, "workloads/05-vcenter-templates");
    await rowMenu(page, "tmpl-ubuntu-2404-golden", "Deploy a virtual machine");
    await page.locator(dialog).getByLabel("Name", { exact: true }).first().fill("web-03");
    await pick(page, "Folder", "web");
    await settle(page, 600);
    await shot(page, "workloads/05-deploy-template", { locator: dialog });
    await esc(page);
  }

  // ------------------------------------------------------------ 06 customization specs
  if (want("06")) {
    await go(page, "/vsphere/customization-specs");
    await shot(page, "workloads/06-specs");
    // A spec's name opens its page.
    await page.getByRole("link", { name: "linux-app-static", exact: true }).first().click();
    await settle(page, 900);
    await page.mouse.move(1430, 890);
    await shot(page, "workloads/06-spec-details");
    await go(page, "/vsphere/customization-specs");
    await rowMenu(page, "win2022-domain-join", "Duplicate");
    await shot(page, "workloads/06-duplicate", { locator: dialog });
    await esc(page);
    await button(page, "Import spec");
    await pick(page, "Workload domain", "w01");
    await page.locator(dialog).locator("input[type=file]").setInputFiles({
      name: "linux-web-dhcp-export.xml",
      mimeType: "application/xml",
      buffer: Buffer.from('<?xml version="1.0"?><ConfigRoot><name>linux-web-dhcp-v2</name></ConfigRoot>'),
    });
    await settle(page, 1200);
    await shot(page, "workloads/06-import-spec", { locator: dialog });
    await esc(page);
  }

  // ------------------------------------------------------------ 07 folders, tags, custom attributes
  if (want("07")) {
    await go(page, "/vsphere/folders");
    await shot(page, "workloads/07-folders");
    await rowMenu(page, "vm / Production", "Create subfolder");
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("batch");
    await shot(page, "workloads/07-create-folder", { locator: dialog });
    await esc(page);
    // A folder's name opens its page.
    await page.getByRole("link", { name: "Production", exact: true }).click();
    await settle(page, 900);
    await shot(page, "workloads/07-folder-page");
    await tab(page, "Permissions");
    await shot(page, "workloads/07-folder-permissions");
    await go(page, "/vsphere/tags");
    await shot(page, "workloads/07-tags");
    await tab(page, "Categories");
    await shot(page, "workloads/07-categories");
    await button(page, "Create category");
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("Data classification");
    await shot(page, "workloads/07-create-category", { locator: dialog });
    await esc(page);
    // Custom attributes and tags on a VM page.
    await go(page, "/vsphere/vms/w01-vc01/vm-205", 2000);
    const card = (title) => page.locator(`section:has(> div > h2:text-is("${title}"))`).first();
    await card("Tags").scrollIntoViewIfNeeded();
    await settle(page, 500);
    await shot(page, "workloads/07-vm-tags", { locator: 'section:has(> div > h2:text-is("Tags"))' });
    await card("Custom attributes").scrollIntoViewIfNeeded();
    await shot(page, "workloads/07-vm-attributes", { locator: 'section:has(> div > h2:text-is("Custom attributes"))' });
    // "Manage" opens the Custom attributes tab of the Tags page.
    await card("Custom attributes").getByRole("button", { name: "Manage" }).click();
    await settle(page, 1200);
    await shot(page, "workloads/07-custom-attributes");
  }

  // ------------------------------------------------------------ 08 datastores and storage policies
  if (want("08")) {
    await go(page, "/vsphere/datastores");
    await shot(page, "workloads/08-datastores");
    await page.getByRole("link", { name: "w01-nfs-iso", exact: true }).click();
    await settle(page, 900);
    await shot(page, "workloads/08-datastore-page");
    // ⋮ → Browse files opens the page on its Files tab.
    await go(page, "/vsphere/datastores");
    await rowMenu(page, "w01-nfs-iso", "Browse files");
    await page.getByRole("button", { name: "iso", exact: true }).first().click();
    await settle(page, 900);
    await shot(page, "workloads/08-browse");
    await go(page, "/vsphere/storage-policies");
    await shot(page, "workloads/08-storage-policies");
    // A policy's name opens its page: details and rules.
    await page.getByRole("link", { name: "Gold - FTT2 RAID-6", exact: true }).first().click();
    await settle(page, 900);
    await page.mouse.move(1430, 890);
    await shot(page, "workloads/08-policy-rules");
    await go(page, "/vsphere/storage-policies");
    await button(page, "New vSAN policy");
    await pick(page, "vCenter Server", "w01");
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("vSAN ESA RAID-1 FTT2");
    await page.locator(dialog).getByLabel("Description", { exact: true }).fill("Critical VMs: 2 failures, mirroring");
    await pick(page, "Failures to tolerate", "2 failures");
    await shot(page, "workloads/08-new-policy", { locator: dialog });
    await esc(page);
  }

  // ------------------------------------------------------------ 09 VM networks
  if (want("09")) {
    await go(page, "/vsphere/networks", 1500);
    await shot(page, "workloads/09-networks");
    await button(page, "Create port group");
    await pick(page, "Workload domain", "w01");
    await settle(page, 400);
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("web-vlan-230");
    await page.locator(dialog).getByLabel("VLAN ID", { exact: true }).fill("230");
    await shot(page, "workloads/09-create-port-group", { locator: dialog });
    await esc(page);
    await rowMenu(page, "app-vlan-210", "Edit port group");
    await page.locator(dialog).getByLabel("VLAN ID", { exact: true }).fill("211");
    await page.waitForTimeout(300);
    await shot(page, "workloads/09-edit-port-group", { locator: dialog });
    await esc(page);
  }

  // ------------------------------------------------------------ 10 snapshots and scheduled tasks
  if (want("10")) {
    await go(page, "/vsphere/snapshots");
    await shot(page, "workloads/10-snapshot-report");
    await rowMenu(page, "db-01", "Delete all snapshots");
    await shot(page, "workloads/10-delete-snapshots", { locator: dialog });
    await esc(page);
    await go(page, "/vsphere/vms/w01-vc01/vm-208", 2000);
    await tab(page, "Scheduled tasks");
    await shot(page, "workloads/10-scheduled-tasks");
    await button(page, "New scheduled task");
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("Friday evening shutdown");
    await pick(page, "Action", "Shut down guest OS");
    await page.locator(dialog).getByRole("radio", { name: "Every few weeks" }).click();
    await page.locator(dialog).getByLabel("Time", { exact: true }).fill("20:00");
    for (const d of ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) {
      const b = page.locator(dialog).getByRole("button", { name: d, exact: true });
      if (((await b.getAttribute("aria-pressed")) === "true") !== (d === "Fri")) await b.click();
    }
    await page.waitForTimeout(300);
    await shot(page, "workloads/10-new-scheduled-task", { locator: dialog });
    await esc(page);
  }

  // ------------------------------------------------------------ 11 alarms and tasks
  if (want("11")) {
    await go(page, "/vsphere/alarms");
    await shot(page, "workloads/11-alarms");
    await rowMenu(page, "Virtual machine memory usage · db-01", "Acknowledge");
    await shot(page, "workloads/11-acknowledge", { locator: dialog });
    await esc(page);
    await go(page, "/admin/vsphere/alarm-definitions");
    await page.getByPlaceholder("Filter", { exact: true }).first().fill("w01");
    await settle(page, 500);
    await shot(page, "workloads/11-alarm-definitions");
    await button(page, "New usage alarm");
    await page.locator(dialog).getByLabel("Name", { exact: true }).fill("VM memory above 90 %");
    await page.locator(dialog).getByLabel("Description", { exact: true }).fill("Page the on-call team when a VM runs out of memory");
    await pick(page, "vCenter Server", "w01");
    await pick(page, "Usage", "Memory");
    await page.locator(dialog).getByLabel("Alert (%)", { exact: true }).fill("90");
    await page.locator(dialog).getByLabel("Email when it turns red", { exact: true }).fill("vm-ops@vcf.lab");
    await shot(page, "workloads/11-new-usage-alarm", { locator: dialog });
    await esc(page);
    await go(page, "/vsphere/tasks");
    await shot(page, "workloads/11-vcenter-tasks");
    await go(page, "/admin/vcf/tasks");
    await shot(page, "workloads/11-sddc-tasks");
  }

  console.log("misses:", await (await page.request.get(`${BASE}/__misses`)).text());
  await browser.close();
};
