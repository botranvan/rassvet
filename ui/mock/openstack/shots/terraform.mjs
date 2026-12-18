// docs/openstack/images/project/terraform.png (Export to Terraform guide, and the website).
// Picks web-01 and the web-lb load balancer with import blocks on, then folds every other
// section so the extensions' sections (load balancers, Kubernetes, DNS) show.
export default async ({ open, settle, shot, BASE }) => {
  const { browser, page } = await open();
  await page.goto(`${BASE}/operations/terraform?import=1`);
  await settle(page, 1200);
  const section = (title) => page.locator("main section").filter({ has: page.locator("button > span.font-semibold", { hasText: title }) }).first();
  await section("Instances").getByText("web-01", { exact: true }).click();
  await section("Load balancers").getByText("web-lb", { exact: true }).click();
  for (const t of await page.locator("main section > button > span.font-semibold").allInnerTexts()) {
    if (!/^(Instances|Load balancers)/.test(t)) await section(t).locator("> button").click();
  }
  // Folding the last sections scrolled the page: start the shot at the page header.
  await page.evaluate(() => [document.scrollingElement, ...document.querySelectorAll("*")].forEach((el) => el && el.scrollTop && (el.scrollTop = 0)));
  await settle(page, 500);
  await shot(page, "project/terraform");
  await browser.close();
};
