# Configuration and access

## Use case

You run Rassvet for your VMware estate: a VMware Cloud Foundation instance, a stand-alone vCenter Server, maybe
a lab ESXi host. You need to add them to `rassvet.toml`, make sure the users' passwords only go where they
should, and decide who may only look, who may power VMs on and off, and who may change everything.

Every VMware cloud is one `[[cloud]]` block in `rassvet.toml`. Users pick it on the sign-in page and sign in
with their own vCenter Single Sign-On account (for example `administrator@vsphere.local` or `DOMAIN\user`).
Rassvet keeps the vCenter sessions and SDDC Manager tokens on the server; the browser only gets a session
cookie.

## 1. Start from the example file

The binary writes the commented example configuration of its own version, so you don't need a source checkout:

```sh
rassvet generate-config                          # writes ./rassvet.example.toml (never replaces a file)
rassvet generate-config -o /etc/rassvet/rassvet.toml
rassvet generate-config --force                  # replace an existing file
rassvet generate-config -o -                     # print to standard output
```

Copy the VMware blocks you need (they are commented out at the end of the file), adjust them and start Rassvet
with `rassvet --config /etc/rassvet/rassvet.toml` (or set `RASSVET_CONFIG`). Rassvet checks the file at
startup and stops with a message naming the `[[cloud]]` and the key at fault.

## 2. Add the cloud

The `platform` key picks how Rassvet talks to the cloud and which sign-in form users get:

| `platform` | Sign-in at (`url`) | What users get |
|---|---|---|
| `vcf` | the SDDC Manager | SDDC Manager pages, plus every workload domain's vCenter Server and NSX Manager, shown together |
| `vcenter` | one vCenter Server (7.0 U2 or later) | the vCenter pages (VMs, clusters, hosts, storage, networks…) |
| `esxi` | a stand-alone ESXi host | an overview of the host only |

Hosts that belong to a vCenter Server or a VCF instance are reached through it: they need no entry of their own.

### VMware Cloud Foundation

```toml
[[cloud]]
id = "vcf"                                   # 1-64 letters, digits, '-', '_' or '.'
name = "VCF Production"                      # shown in the cloud picker
platform = "vcf"
url = "https://sddc-manager.example.com"     # `auth_url` is accepted as well
ca_file = "/etc/ssl/certs/vmca-root.pem"     # optional, see TLS below
insecure_tls = false

# How Rassvet reaches each workload domain's vCenter Server (default https://<fqdn>):
# vcenter_urls = { "sfo-w01-vc01.example.com" = "https://10.0.0.5" }
# The DNS domains whose vCenter Servers get the user's password:
# vcenter_domains = ["example.com"]

# NSX Managers: "user" (default) or "service"
# nsx_auth = "service"
# nsx_user = "svc-rassvet@example.com"
# nsx_password_file = "/etc/rassvet/nsx-password"
# nsx_urls = { "sfo-w01-nsx01.example.com" = "https://10.0.0.6" }
```

When a user signs in, Rassvet signs in to the SDDC Manager, asks it for the vCenter Servers and NSX Managers
of every workload domain, and signs in to each of them with the same account. A vCenter Server that refuses
the account or can't be reached doesn't fail the sign-in: the user still gets the others, and that vCenter is
reported with its error. The password is used for these sign-ins and is not kept.

### vCenter Server and ESXi

```toml
[[cloud]]
id = "dc1"
name = "DC1 vCenter"
platform = "vcenter"                         # or "esxi" for a stand-alone host
url = "https://vcenter.example.com"
# ca_file = "/etc/ssl/certs/vmca-root.pem"
insecure_tls = false
```

Only `id`, `name`, `platform`, `url`, `ca_file`, `insecure_tls` and `[cloud.extensions.*]` apply here. The `vcenter_*` keys are for `vcf` clouds, and `nsx_*` keys on any other
platform stop Rassvet at startup.

## 3. TLS

- `url` (and every `vcenter_urls` / `nsx_urls` value) must start with `https://`. Plain `http://` is
  accepted but logged as a warning at startup: passwords and tokens would cross the network unencrypted.
- `ca_file` is a PEM file with one or more CA certificates, **added** to the system's trusted roots. It is
  used for every endpoint of the cloud: the SDDC Manager, the vCenter Servers and the NSX Managers. For
  vCenter Servers with their own certificates, this is the VMCA root certificate (download it from the
  vCenter's start page, **Download trusted root CA certificates**).
- `insecure_tls = true` turns certificate checks off. Rassvet logs a warning for it at every start. Use
  `ca_file` instead.

## 4. Where the user's password goes

The SDDC Manager tells Rassvet the FQDNs of the vCenter Servers and NSX Managers. Rassvet only sends the
user's password to an FQDN that is:

- in one of the `vcenter_domains` (a suffix match on `.<domain>`: `sfo-w01-vc01.example.com` is in
  `example.com`, `example.com.attacker.test` is not), or
- a key of `vcenter_urls` (or `nsx_urls` for NSX Managers).

Without `vcenter_domains`, the default is the SDDC Manager's own domain (`sddc-manager.example.com` →
`example.com`). Anything else is skipped with the message *"… is outside the domains Rassvet signs in to …;
add it to vcenter_urls or vcenter_domains in rassvet.toml"*. This way, a changed or tampered entry in the
SDDC Manager's inventory can't make Rassvet send passwords to another host.

Use `vcenter_urls` / `nsx_urls` when Rassvet reaches a manager under another address (a proxy, NAT, a
management IP): the key is the FQDN the SDDC Manager knows, the value the URL Rassvet connects to.

## 5. NSX sign-in

The NSX pages ([Networking and NSX](06-networking-nsx.md)) need a session on each workload domain's NSX
Manager. `nsx_auth` chooses whose:

- `user` (default): the user's own account, sent only to NSX Managers in `vcenter_domains` or `nsx_urls`.
  NSX must know the account (a local, LDAP or VIDM user). VCF 9 identity broker users may not be able to sign
  in to the NSX API with a password.
- `service`: one NSX account for everyone, `nsx_user` with the password in `nsx_password_file`. Both are
  required; the file must exist at startup and is read at each sign-in, so make it readable by Rassvet only.
  NSX pages are for admins of the cloud only (see section 7), so only they act as that NSX user.

## 6. Extension settings

Extensions have their own table under the cloud, `[cloud.extensions.<id>]`. For VCF Operations (alerts and
resource health, see [VCF Operations](14-vcf-operations.md)):

```toml
[cloud.extensions.vcf-operations]
# enabled = false                            # on by default for VCF clouds
# url = "https://ops.example.com"            # default: found through the SDDC Manager; required on vCenter clouds
# auth = "user"                              # or "service" with user + password_file
# user = "svc-rassvet"
# password_file = "/etc/rassvet/operations-password"
# auth_source = "corp-ad"                    # an LDAP / AD source; default: local users
```

With `auth = "user"` the user's password is only sent within `vcenter_domains` or to an explicit `url`.

## 7. User and admin screens: roles from the platform

Rassvet has no role setting of its own. As on OpenStack, where Keystone roles decide, the role comes from the
platform when the user signs in:

| Cloud | Admin when |
|---|---|
| `vcenter` | the account holds **Authorization.ModifyPermissions** (*Permissions → Modify permission*) on the vCenter inventory root, as the built-in *Administrator* role does. Rassvet asks vCenter for the account's own privileges (vim25 `HasPrivilegeOnEntities`). |
| `vcf` | the SDDC Manager lists the account with the role **ADMIN** or **OPERATOR**, or the account is an admin (as above) of one of the instance's vCenter Servers. SDDC Manager roles given to a group are found through that vCenter check. |
| `esxi` | always: the host's own account. |

- **Admins** get a **User / Admin** switch next to the cloud name. The Admin screens (under `/admin`) hold the
  infrastructure: clusters, hosts, resource pools, datastore clusters, alarm definitions, vCenter roles, key
  providers, certificates, the vCenter appliance and, on VCF, workload domains, the SDDC Manager pages and NSX.
- **Everyone else** gets the user screens: virtual machines, templates, customization specs, folders, tags,
  the snapshot report, datastores, storage policies, VM networks, alarms and tasks, and the extensions (VKS,
  VCF Operations with `auth = "user"`). Opening an `/admin/...` address sends them to the overview.
- The user menu shows the role Rassvet found (**Role: SDDC Manager ADMIN**, **Role: vCenter user**, …). If
  vCenter can't be asked, the account is treated as a user (*vCenter user (privileges unknown)*).
- Besides the screens, Rassvet itself refuses (403) the NSX pages and extensions that use a service account
  (`nsx_auth = "service"`, VCF Operations `auth = "service"`) to non-admins, since those don't act as the user.

![A user's screens and role](../images/admin/01-user-screens.png)

![An admin's screens with the User / Admin switch](../images/admin/01-admin-screens.png)

> The role only picks the screens. Every call is still made with the user's own account, so vCenter, the
> SDDC Manager and NSX check their own permissions: an admin without rights on an object gets the platform's
> refusal, and a user with rights can still make those changes in the vSphere Client.

An old `[cloud.access]` table is ignored; Rassvet logs a warning at startup until it is removed.

## 8. What Rassvet forwards, and what it logs

- **Allow-list.** Rassvet does not pass arbitrary API calls through. The vCenter and SDDC Manager gateways
  only forward the method, path and action combinations the pages use; other calls are refused before they
  reach the manager. Guest process and file operations, appliance management, SSO administration and SDDC
  Manager credential APIs are not on the list. Operations that carry passwords (creating a workload domain
  or an edge cluster, password rotation) go through dedicated server routes instead (see
  [Workload domains](02-workload-domains.md)).
- **Size limit.** Answers from vCenter or the SDDC Manager larger than 32 MiB are refused.
- **Audit log.** Every change made through Rassvet (create, power, reconfigure, delete…) is logged on the
  `rassvet::audit` log target with the cloud, the user, the method, the path and the outcome (*change
  accepted*, or *change refused or failed* with the status and error). Request and response bodies are never
  logged, so passwords don't end up there. Keep the target at `info` if you set a custom `[log] level` filter
  (e.g. `level = "warn,rassvet::audit=info"`), and send the lines to your SIEM.

## Related

- [Roles and permissions](07-roles-and-permissions.md) for vCenter's own roles and permissions.
- [Getting started](../workloads/01-getting-started.md) for signing in and finding your way.
