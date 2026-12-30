// docs/openstack/images/project: dlg-network.png (Create network, Subnet tab with a specific gateway),
// dlg-router.png (Create router), router-detail.png (Interfaces tab), dlg-connect-port.png.
const json = (page, path, body) =>
  page.evaluate(([u, b]) => fetch("/api/os/network/" + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), [path, body]);

export default async ({ open, settle, shot, BASE }) => {
  const { browser, page } = await open();
  await page.goto(`${BASE}/network/networks?new=1`);
  await settle(page);
  await page.getByLabel("Name", { exact: true }).fill("my-net");
  await page.getByRole("switch", { name: /Create a subnet/ }).click();
  await page.getByLabel("Network address (CIDR)").fill("10.20.0.0/24");
  await page.getByText("First address", { exact: true }).click();
  await page.getByRole("option", { name: /Specific address/ }).click();
  await page.getByLabel("Gateway IP").fill("10.20.0.254");
  await settle(page, 500);
  await shot(page, "project/dlg-network");

  await page.goto(`${BASE}/network/routers?new=1`);
  await settle(page);
  await page.getByLabel("Name", { exact: true }).fill("my-router");
  await settle(page, 300);
  await shot(page, "project/dlg-router");

  // A free port with a chosen address, to connect as an interface.
  const subnets = await page.evaluate(() => fetch("/api/os/network/subnets").then((r) => r.json()));
  const s = subnets.subnets.find((x) => x.name === "vlan-trunk-net-v4");
  await json(page, "ports", { port: { name: "edge-leg", network_id: s.network_id, fixed_ips: [{ subnet_id: s.id, ip_address: "10.50.0.254" }] } });
  const routers = await page.evaluate(() => fetch("/api/os/network/routers").then((r) => r.json()));
  const rt = routers.routers.find((r) => r.name === "edge-router");
  await page.goto(`${BASE}/network/routers/${rt.id}?tab=interfaces`);
  await settle(page, 900);
  await shot(page, "project/router-detail");
  await page.getByRole("button", { name: "Connect port" }).click();
  await settle(page, 600);
  await page.getByText("Choose a port").click();
  await page.getByRole("option", { name: /edge-leg/ }).click();
  await settle(page, 400);
  await shot(page, "project/dlg-connect-port");
  await browser.close();
};
