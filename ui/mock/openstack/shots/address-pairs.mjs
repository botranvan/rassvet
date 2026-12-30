// docs/openstack/images/project/dlg-address-pairs.png: Allowed address pairs of web-01's port.
export default async ({ open, settle, shot, BASE }) => {
  const { browser, page } = await open();
  await page.goto(`${BASE}/network/ports`);
  await settle(page, 900);
  await page.locator("main tbody tr", { hasText: "web-01" }).first().getByRole("button", { name: /actions/i }).click();
  await page.getByRole("menuitem", { name: /Allowed address pairs/ }).click();
  await settle(page, 500);
  const ip = page.getByLabel("IP address or CIDR");
  if (!(await ip.count())) await page.getByRole("button", { name: "Add address pair" }).click();
  await ip.last().fill("10.10.0.100");
  await settle(page, 300);
  await shot(page, "project/dlg-address-pairs");
  await browser.close();
};
