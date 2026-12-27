# Provider networks

## Use case

Projects need an external network for router gateways and floating IPs, and perhaps a shared network that
maps straight onto a data-center VLAN. Only admins can create these "provider" networks, because they are tied
to the physical network.

## Create an external network

1. In the admin view go to **Network → All networks** and click **Create provider network**.
2. Enter a **Name** (e.g. `public`) and choose the owning **Project** (usually the admin project).
3. Choose the **Network type** (*flat*, *vlan*, *vxlan*, *geneve*…). For *flat* and *vlan* also enter the
   **Physical network** (from the agents' bridge mappings, e.g. `physnet1`) and, for *vlan*, the **VLAN ID**
   (for overlay types the **Segmentation ID** is optional).
4. Turn on **External network** (usable for router gateways and floating IPs).
5. Keep **Create a subnet** on and enter the public range in **Network address (CIDR)** with its **Gateway**.
   Turn **DHCP** off for external networks.
6. Click **Create network**.

![Create provider network](../images/admin/dlg-provider-net.png)

To limit the floating IP range, edit the subnet afterwards (network page → **Subnets**) and set its
**Allocation pools**.

## Create a shared network

Same steps, but turn on **Shared** (every project can attach ports to it) instead of, or in addition to,
**External network**. To share with chosen projects only, leave **Shared** off and use the network's
**Sharing** tab (RBAC) to add projects.

![All networks](../images/admin/admin-networks.png)

## Related admin pages

- **Network agents** — L3, DHCP, metadata and OVN agents; enable/disable, and move routers or networks between
  agents.
- **IP availability** — used and free addresses per network and subnet; watch the external network.
- **Floating IPs** — allocate an address for any project, optionally a specific one.
- **RBAC policies** and **QoS policies** — of every project.

## QoS (admins only)

Everything about QoS is shown to admins only: **Network → QoS policies** (in both views), the **QoS policy**
fields of networks and ports, QoS policies in **Sharing (RBAC)**, and the QoS policy search in Ctrl K.
Other users see none of it (and Rassvet doesn't read QoS policies for them); volume QoS (**Storage → QoS
specs**, volume types) was already admin-only.

### QoS on a router's gateway

With Neutron's `qos-gateway-ip` extension, a QoS policy can shape the traffic through a router's external
gateway IPs (SNAT and the router's own traffic; floating IPs keep their own policy):

- on the router, **⋮ → Gateway QoS policy** (needs an external gateway), or pick a **Gateway QoS policy**
  when creating the router or setting its gateway;
- or from the policy, **Apply policy → Router gateway**.

The router's **External gateway** card shows the policy, and the policy's **Applied to** tab lists the
router gateways using it (remove it there with **Remove policy**).
