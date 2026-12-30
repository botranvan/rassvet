# Networks and routers

## Use case

You want a private network for your instances that can still reach the internet and accept floating IPs —
the classic "private subnet behind a router" setup:

```
instances ── my-net (10.20.0.0/24) ── my-router ── external network (public)
```

## 1. Create the network and its subnet

1. Go to **Network → Networks** and click **Create network**.
2. Enter a **Name**, e.g. `my-net`.
3. A network is created without a subnet unless you turn on **Create a subnet** (instances need a subnet to
   get an IP address). The dialog then has two tabs, **Network** and **Subnet**, and opens the **Subnet** tab,
   which has the same fields as **Subnets → Create subnet** on the network's page:
   - **Subnet name** (default `<network>-subnet`);
   - **Network address (CIDR)**, e.g. `10.20.0.0/24` — or choose **Allocate from a subnet pool** if your cloud
     offers pools;
   - **Gateway**: **First address**, a **Specific address** you type (e.g. `10.20.0.254`), or **No gateway**;
   - **DHCP**, **DNS servers**, **Allocation pools**, **Host routes** and **Description**.
4. Click **Create network**.

![Create network](../images/project/dlg-network.png)

The network's page has **Overview**, **Subnets**, **Ports** and **Sharing** tabs. Use **Subnets → Create
subnet** to add more subnets (IPv6, allocation pools, host routes).

## 2. Create a router with an external gateway

1. Go to **Network → Routers** and click **Create router**.
2. Enter a **Name**, choose the **External network** (gives outbound access and allows floating IPs) and, in
   **Connect subnet**, pick the subnet you just created.
3. Click **Create router**.

![Create router](../images/project/dlg-router.png)

Other router actions: **Add routes**, **Change gateway**, **Clear gateway**, **Disconnect subnet**,
**Edit router**, **Delete router**.

### Connect subnets and ports

To connect more subnets later: router **⋮ → Connect subnet** (or the **Interfaces** tab on the router's
page). The subnet list shows only subnets the router can use: not those of external networks or of its
gateway network, not those already connected or overlapping a connected one, not those without a gateway IP
or whose gateway IP another router holds, and (unless you are an admin) only your project's own.

To connect an existing port instead (like `openstack router add port <router> <port>`), use **Connect port**
on the router's **Interfaces** tab. The router takes the port and its fixed IP, so you can give a router an
address other than the subnet's gateway: create the port with that IP first (**Network → Ports**). Only ports
the router can use are listed: not attached to anything, with at most one IPv4 address, on a subnet the router
isn't connected to yet (and not overlapping one), not on an external network, and (unless you are an admin)
of your project. If the IP isn't the subnet's gateway, instances still use the gateway as their default
route, so add a host route to reach networks behind this router.

![Connect port](../images/project/dlg-connect-port.png)

### Extra routes

**Extra routes** send traffic for a destination network to a next hop on one of the router's subnets (a VPN
appliance, another router): router **⋮ → Add routes**, or the **Routes** tab on the router's page, which
lists them with the subnet each next hop is reached through and lets you edit or remove them. The next hop
must be in a subnet connected to the router, or in its external gateway's subnet.

Routes keep the order you entered them in: new routes go last, an edited route stays in its row, and the
Routes tab doesn't sort by column. Neutron itself lists routes in its own order (by destination), so Rassvet
remembers the order per router, and per subnet for host routes, in this browser; routes added elsewhere
(CLI, another browser) are shown after them.

![Router page](../images/project/router-detail.png)

## 3. Launch instances on the network

Choose `my-net` in the **Networks & ports** step of the [launch wizard](02-launch-instance.md), then give the
instance a [floating IP](08-floating-ips.md) if it must be reachable from outside.

## See how everything connects

**Network → Topology** draws your networks, routers and instances:

- **Graph** — networks as hubs; drag nodes to arrange, hover to trace, click for details.
- **Diagram** — networks as vertical bars and devices as rows, one line and IP per port.
- **3D** — the same graph in three dimensions.
- **Port map** — a table of every device, network, IP and MAC.

Zoom with Ctrl/⌘ + scroll or pinch, pan by dragging the background, and use **Export SVG** to save a picture.

![Topology](../images/project/topology.png)

## Ports

**Network → Ports** lists every port of the project. Filter by **Attached to** (instance, router, DHCP,
unattached…) and, for instances, by an instance name pattern. Ports can be created in advance (fixed IP, MAC,
security groups) and attached when launching an instance with **Add an existing port**.

### Allowed address pairs

By default port security only lets a port send from its own fixed IPs and MAC. To let it use more
addresses, choose **⋮ → Allowed address pairs** on the port (on **Network → Ports**, a network's **Ports**
tab, or an instance's **Interfaces** tab) and add one row per address:

- an IP address (`10.0.0.100`), e.g. a VRRP / keepalived VIP that moves between two instances — add the
  same address on the ports of both;
- a CIDR (`192.168.50.0/24`) for the networks behind an instance that routes or filters traffic;
- optionally a MAC address; left empty, the port's own MAC is used.

**Save** replaces the port's list. The menu entry shows how many pairs a port has; it is off on ports
whose port security is disabled (they already accept any address) and on router and DHCP ports.

![Allowed address pairs](../images/project/dlg-address-pairs.png)
