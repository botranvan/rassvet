# Floating IPs

## Use case

Your instance has a private address only. To reach it from the internet (SSH, a web site) you give it a
floating IP: a public address from an external network that you can move between instances.

![Floating IPs](../images/project/fips.png)

## Allocate an address

1. Go to **Network → Floating IPs** and click **Allocate IP**.
2. Choose the **Pool (external network)**, add a **Description** if you like, click **Allocate**.

![Allocate floating IP](../images/project/dlg-fip-alloc.png)

## Associate it with an instance

From the floating IP: **⋮ → Associate**, choose the instance's port, confirm.

Or from the instance: **Actions → Associate floating IP**; there you can also **Allocate a new floating IP**
in one go. See [Work with instances](03-manage-instances.md#give-the-instance-a-public-ip).

The instance's network must be behind a router with a gateway on that external network
([Networks and routers](06-networks-and-routers.md)), and a [security group](07-security-groups.md) must
allow the traffic.

## Port forwarding

One floating IP can serve several instances, each on its own port — e.g. SSH to three instances through
`203.0.113.20:2201`, `:2202` and `:2203`. It needs the Neutron `floating-ip-port-forwarding` extension (the menu
entry is hidden without it) and an address that is **not associated**.

1. Choose the address's **⋮ → Port forwarding…** (or click *N port forwarding rules* in **Points to**).
2. Under **New rule** pick the **Protocol** (TCP or UDP), the **Instance port**, the **External port** and the
   **Internal port** (defaults to the external one). With the port-ranges extension, both can be ranges like
   `8000:8010`. An external port already forwarded on the address is refused before it is sent.
3. Click **Add rule**. Existing rules are listed above; the bin icon removes one.

The instance's security group must still allow the internal port.

## Move or release

- **Associate** again to point the address at another port.
- **Release** returns it to the pool. Floating IPs count against your quota (and are often billed) even when
  not associated — release the ones you don't use. [Cleanup](13-cleanup.md) lists them.
