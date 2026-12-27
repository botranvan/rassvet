// Screenshots of docs/vcf/workloads/01–04 (getting started, create a VM, manage VMs, VM hardware).
//   PORT=8091 node mock/vcf/server.mjs &
//   BASE=http://127.0.0.1:8091 node mock/vcf/shoot.mjs shots mock/vcf/shots/workloads-01-04.mjs [01|02|03|04 …]
const only = process.argv.slice(4);
const want = (p) => !only.length || only.includes(p);

export default async ({ open, settle, shot, BASE }) => {
  const VM = "/vsphere/vms/w01-vc01/vm-205"; // db-01: running, snapshots, two adapters, serial port
  const dialog = "dialog[open]";
  const closeDialog = async (page) => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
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
  const menu = async (page, item) => {
    await page.getByRole("menuitem", { name: item }).first().click();
    await settle(page, 900);
  };
  /** Opens a Picker and chooses an option. */
  const pick = async (page, trigger, option) => {
    await trigger.click();
    await page.waitForTimeout(250);
    await page.getByRole("option", { name: option }).first().click();
    await page.waitForTimeout(250);
  };
  /** The "Actions" menu of the VM page header. */
  const actions = async (page) => {
    await page.locator("header, main").getByRole("button", { name: /^Actions/ }).first().click();
    await page.waitForTimeout(300);
  };

  // ------------------------------------------------------------ 01 getting started
  if (want("01")) {
    {
      const { browser, page } = await open({ signedIn: false });
      await page.goto(BASE + "/");
      await settle(page, 1000);
      await shot(page, "workloads/01-platform-picker");
      await page.getByText("VMware Cloud Foundation", { exact: true }).first().click();
      await settle(page, 600);
      await page.getByLabel("Username").fill("administrator@vsphere.local");
      await page.getByLabel("Password").fill("••••••••••••");
      await shot(page, "workloads/01-sign-in");
      await browser.close();
    }
    const { browser, page } = await open();
    await page.goto(BASE + "/admin");   // the admin overview (an admin account)
    await settle(page, 2000);
    await shot(page, "workloads/01-overview");
    await page.getByRole("heading", { name: "Alarms" }).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.mouse.wheel(0, -40);
    await page.waitForTimeout(400);
    await shot(page, "workloads/01-overview-lower");
    await page.getByRole("heading", { name: "Components" }).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.mouse.wheel(0, -40);
    await page.waitForTimeout(400);
    await shot(page, "workloads/01-overview-components");
    await page.getByRole("heading", { name: "VCF Lab" }).first().evaluate((el) => el.scrollIntoView({ block: "end" }));
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: /VCF Lab/ }).first().click();
    await page.waitForTimeout(400);
    await shot(page, "workloads/01-cloud-menu", { clip: { x: 0, y: 0, width: 1440, height: 420 } });
    await browser.close();
  }

  // ------------------------------------------------------------ 02 create a VM
  if (want("02")) {
    const { browser, page } = await open();
    const step = async (name) => {
      await page.getByRole("navigation", { name: "Steps" }).getByRole("button", { name: new RegExp(name) }).first().click();
      await settle(page, 800);
    };
    // A new, empty VM installed from an ISO image.
    await page.goto(BASE + "/vsphere/vms/new");
    await settle(page, 1500);
    await page.getByLabel("Virtual machine name").fill("app-03");
    await pick(page, page.getByRole("button", { name: "Guest OS", exact: true }), "Red Hat Enterprise Linux 9 (64-bit)");
    await shot(page, "workloads/02-details");
    await step("Size");
    await page.getByRole("button", { name: /^medium/ }).first().click();
    await shot(page, "workloads/02-size");
    await step("Placement");
    await pick(page, page.getByRole("button", { name: "Folder", exact: true }), /^app/);
    await pick(page, page.getByRole("button", { name: "Datastore", exact: true }), /^w01-cl01-ds-vsan01/);
    await shot(page, "workloads/02-placement");
    await step("Disks");
    await page.getByRole("button", { name: "Add a data disk" }).click();
    await pick(page, page.getByRole("button", { name: "ISO image", exact: true }), /^rhel-9/);
    await shot(page, "workloads/02-disks-media");
    await step("Networks");
    await pick(page, page.getByRole("button", { name: "Adapter 1", exact: true }), "app-vlan-210");
    await shot(page, "workloads/02-networks");
    await step("Review");
    await shot(page, "workloads/02-review");
    // From a content library template, with a customization spec.
    await page.goto(BASE + "/vsphere/vms/new");
    await settle(page, 1500);
    await page.getByLabel("Virtual machine name").fill("app-03");
    await step("Source");
    await page.getByRole("tab", { name: /From a template/ }).first().click();
    await settle(page, 600);
    await page.getByText("rhel-9.4-golden", { exact: true }).first().click();
    await settle(page, 400);
    await pick(page, page.getByRole("button", { name: "Guest customization", exact: true }), /linux-app-static/).catch(() => {});
    await shot(page, "workloads/02-source");
    await browser.close();
  }

  // ------------------------------------------------------------ 03 manage VMs
  if (want("03")) {
    const { browser, page } = await open();
    await page.goto(BASE + "/vsphere/vms");
    await settle(page, 1500);
    await shot(page, "workloads/03-vm-list");
    // Bulk selection
    const boxes = page.getByRole("checkbox", { name: /Select (web-01|web-02|app-01)/ });
    for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).check();
    await page.waitForTimeout(300);
    await shot(page, "workloads/03-bulk-actions");
    await browser.close();

    const b = await open();
    const p = b.page;
    await p.goto(BASE + VM);
    await settle(p, 2000);
    await shot(p, "workloads/03-vm-overview");
    // Tabs past the sixth are in the Others menu.
    await p.getByRole("button", { name: /^Others/ }).click();
    await p.waitForTimeout(400);
    await shot(p, "workloads/03-vm-others-menu");
    await p.keyboard.press("Escape");
    await p.waitForTimeout(300);
    await actions(p);
    await shot(p, "workloads/03-vm-actions-menu");
    await menu(p, /^Clone/);
    await p.locator(dialog).getByRole("textbox", { name: "Name", exact: true }).fill("db-03");
    await pick(p, p.locator(dialog).getByRole("button", { name: "Cluster", exact: true }), /^w01-cl01/);
    await pick(p, p.locator(dialog).getByRole("button", { name: "Folder", exact: true }), /^databases/);
    await shot(p, "workloads/03-clone", { locator: dialog });
    await closeDialog(p);
    await actions(p);
    await menu(p, /^Migrate/);
    await pick(p, p.locator(dialog).getByRole("button", { name: "Host", exact: true }), /^w01-esx03/);
    await shot(p, "workloads/03-migrate", { locator: dialog });
    await closeDialog(p);
    await actions(p);
    await menu(p, /Console screenshot/);
    await settle(p, 2500);
    await shot(p, "workloads/03-console-screenshot", { locator: dialog });
    await closeDialog(p);
    await actions(p);
    await menu(p, /^Delete virtual machine/);
    await p.locator(`${dialog} input`).first().fill("db-01").catch(() => {});
    await shot(p, "workloads/03-delete", { locator: dialog });
    await closeDialog(p);
    await p.getByRole("button", { name: "Console", exact: true }).first().click();
    await settle(p, 4000);
    await shot(p, "workloads/03-web-console");

    await tab(p, /^Snapshots/);
    await shot(p, "workloads/03-snapshots");
    await p.getByRole("button", { name: /Take snapshot/ }).first().click();
    await settle(p, 500);
    await p.getByRole("textbox", { name: "Name", exact: true }).fill("pre-patch-2027-01");
    await shot(p, "workloads/03-take-snapshot", { locator: dialog });
    await closeDialog(p);
    await tab(p, /^Performance/);
    await shot(p, "workloads/03-performance");
    await tab(p, /^Events/);
    await shot(p, "workloads/03-events");
    await b.browser.close();
  }

  // ------------------------------------------------------------ 04 hardware and settings
  if (want("04")) {
    const { browser, page } = await open();
    const d = () => page.locator(dialog);
    /** The ⋮ menu of the n-th row of a device list. */
    const rowMenu = async (n = 0) => {
      await page.locator("main table").getByRole("button", { name: /^Actions for / }).nth(n).click();
      await page.waitForTimeout(300);
    };
    const card = async (title) => {
      await page.getByRole("heading", { name: title, exact: true }).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(300);
    };
    /** The Edit button of the Overview card with this title. */
    const editOf = (title) =>
      page.getByRole("heading", { name: title, exact: true }).first().locator("xpath=ancestor::*[.//button[normalize-space()='Edit']][1]").getByRole("button", { name: "Edit", exact: true }).first().click();
    await page.goto(BASE + VM);
    await settle(page, 2000);
    // Settings cards of the Overview
    await card("Storage policy");
    await shot(page, "workloads/04-overview-settings");
    await editOf("Resource allocation");
    await settle(page, 500);
    await shot(page, "workloads/04-resource-allocation", { locator: dialog });
    await closeDialog(page);
    await editOf("Boot options");
    await settle(page, 500);
    await shot(page, "workloads/04-boot-options", { locator: dialog });
    await closeDialog(page);
    await actions(page);
    await menu(page, /^Change CPU and memory/);
    await shot(page, "workloads/04-cpu-memory", { locator: dialog });
    await closeDialog(page);

    // Disks
    await tab(page, /^Disks/);
    await shot(page, "workloads/04-disks");
    await rowMenu(1);
    await menu(page, /^Extend disk/);
    await d().getByRole("spinbutton").first().fill("750");
    await shot(page, "workloads/04-extend-disk", { locator: dialog });
    await closeDialog(page);

    // Network adapters
    await tab(page, /^Network adapters/);
    await page.getByRole("button", { name: "Add network adapter" }).click();
    await settle(page, 500);
    await pick(page, d().getByRole("button", { name: "Network", exact: true }), /^seg-app-tier/);
    await shot(page, "workloads/04-add-network-adapter-dialog", { locator: dialog });
    await closeDialog(page);
    await rowMenu(0);
    await shot(page, "workloads/04-network-adapters");
    await page.keyboard.press("Escape");

    // CD/DVD drives: insert an ISO from a datastore
    await tab(page, /^CD\/DVD/);
    await rowMenu(0);
    await menu(page, /^Insert ISO from datastore/);
    await settle(page, 800);
    await pick(page, d().getByRole("button", { name: "Datastore", exact: true }), /^w01-nfs-iso/).catch(() => {});
    await settle(page, 800);
    await d().getByText("iso", { exact: true }).first().click().catch(() => {});
    await settle(page, 800);
    await d().getByText("rhel-9.4-x86_64-dvd.iso", { exact: true }).first().click().catch(() => {});
    await settle(page, 300);
    await shot(page, "workloads/04-insert-iso", { locator: dialog });
    await closeDialog(page);

    // Security and devices of a running VM
    await tab(page, /^Security and devices/);
    await shot(page, "workloads/04-security-devices");
    await browser.close();

    // A powered-off VM: encrypt, add a serial port
    const b = await open();
    const p = b.page;
    await p.goto(BASE + "/vsphere/vms/w01-vc01/vm-206");
    await settle(p, 1500);
    await tab(p, /^Security and devices/);
    await p.getByRole("button", { name: "Encrypt" }).click();
    await settle(p, 800);
    await shot(p, "workloads/04-encrypt", { locator: dialog });
    await closeDialog(p);
    await p.getByRole("button", { name: "Add serial port" }).click();
    await settle(p, 500);
    await shot(p, "workloads/04-add-serial-port", { locator: dialog });
    await closeDialog(p);
    // PCI passthrough and SR-IOV of a GPU VM
    await p.goto(BASE + "/vsphere/vms/w01-vc01/vm-210");
    await settle(p, 1500);
    await tab(p, /^Security and devices/);
    await p.getByRole("heading", { name: "USB controllers and GPUs" }).first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await p.waitForTimeout(300);
    await shot(p, "workloads/04-passthrough");
    await b.browser.close();
  }
};
