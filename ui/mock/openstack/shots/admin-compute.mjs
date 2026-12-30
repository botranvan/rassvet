// docs/openstack/images/admin: admin-aggregates.png, admin-aggregate-detail.png (Hosts tab),
// admin-zones.png (paged zone cards), dlg-migrate.png (destination hosts that fit).
export default async ({ open, settle, shot, BASE }) => {
  const { browser, page } = await open();
  await page.goto(`${BASE}/admin/compute/aggregates`);
  await settle(page, 900);
  await shot(page, "admin/admin-aggregates");
  await page.goto(`${BASE}/admin/compute/aggregates/1?tab=hosts`);
  await settle(page, 900);
  await shot(page, "admin/admin-aggregate-detail");
  await page.goto(`${BASE}/admin/compute/availability-zones`);
  await settle(page, 900);
  await shot(page, "admin/admin-zones");
  await page.goto(`${BASE}/admin/compute/instances?find=web-01`);
  await settle(page, 900);
  await page.locator("main tbody tr", { hasText: "web-01" }).first().getByRole("button", { name: /actions/i }).click();
  await page.getByRole("menuitem", { name: /^Live migrate/ }).click();
  await settle(page, 800);
  const pick = page.getByText(/Let the scheduler choose|Choose a host|Automatic/).first();
  if (await pick.count()) {
    await pick.click();
    await settle(page, 300);
  }
  await shot(page, "admin/dlg-migrate");
  await browser.close();
};
