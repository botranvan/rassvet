# Key providers and encryption

## Use case

Security asks for VMs encrypted at rest, and Windows 11 guests need a virtual TPM. Both need a **key
provider** in vCenter: the native key provider built into vCenter, or a standard provider backed by external
KMIP key servers. Set one up once per vCenter, make it the default, and back it up — without it encrypted VMs
can't be powered on.

## The key providers list

Open **Management → Key providers**. With several
workload domains, pick the vCenter in the selector at the top right.

| Column | Meaning |
|--------|---------|
| **Key provider** | name, with a *Default* badge on the default one; click it to open the provider's page |
| **Type** | *Native*, *Standard (KMIP)* or *Trust Authority* |
| **Health** | as vCenter reports it: *Healthy*, *Warning*, *Error* or *Unknown* |
| **Backup** | native providers only: *Backed up* or *Not backed up* |
| **Hosts** | *All*, or *With a TPM only* |
| **KMIP servers** | standard providers: their servers |

![Key providers of a vCenter](../images/admin/08-key-providers.png)

## A key provider's page

Click a provider's name. The header shows its health, type and *Default* badge, with buttons for what can be
done to it: **Set as default** (when it isn't), **Back up…** (native providers) and **Delete**.

- **Overview**: the **Details** (name, type, default, health; for a native provider its backup state and
  which hosts it is for; for a standard provider its KMIP servers) and, for a standard provider, the
  **Trust** card: **Overall** connection state and the **Client certificate** vCenter presents to the key
  servers, with its issuer, validity and fingerprint.
- **KMIP servers** (standard providers only): the provider's key servers and the trust between them and
  vCenter (below).

## Add a native key provider

vCenter keeps the keys itself and hands them to the hosts: no external key server is needed.

1. Click **Add native key provider** and enter a **Name** (1–80 letters, digits, spaces or `-_.`).
2. Turn on **Use only on hosts with a TPM 2.0 (keys sealed in the host's TPM)** if every host that will run
   encrypted VMs has a TPM.
3. Click **Add**, then back it up straight away (below).

### Back up a native key provider

1. Choose **⋮ → Back up…** on the provider, or **Back up…** on its page.
2. Enter a **Password** (at least 8 characters) and **Repeat the password**.
3. Click **Download backup**. The browser saves a password-protected `.p12` file and the **Backup** column
   changes to *Backed up*.

![Back up a native key provider](../images/admin/08-back-up-native-provider.png)

> Keep the file and the password safe and apart: anyone with both can decrypt this vCenter's VMs, and without
> them a lost vCenter's VMs can't be restored.

### Restore a native key provider

After rebuilding a vCenter, or on another vCenter that must run the same encrypted VMs:

1. Click **Restore backup…** and choose the **Backup file (.p12)** (up to 1 MiB) and its **Password**.
2. Click **Check the file**. Rassvet shows the **Key provider** name, when it was **Backed up** and which
   **Hosts** it is for.
3. Click **Restore**. VMs encrypted with its keys can be powered on again.

## Add a standard (KMIP) key provider

Keys come from external KMIP key servers. Both sides must trust each other before vCenter can get keys.

1. Click **Add standard key provider**.
2. Enter the **Key provider name**, the first **Server name**, its **Address** and **Port** (default `5696`),
   optionally a **Proxy (optional)** with **Proxy port**, and the **User name (optional)** and
   **Password (optional)** if the key server needs them.
3. Click **Add**.
4. Click the new provider's name (or choose **⋮ → KMIP servers and trust**) and open the **KMIP servers**
   tab. It lists each **Server** with its **Address**, **Status**, **vCenter trusts it**, **It trusts
   vCenter** and **Certificate expires**. **▸** in front of a server shows the certificate it presents:
   **Subject**, **Issuer**, **Serial number**, **Valid** and **Fingerprint**.

![KMIP servers tab of a standard key provider](../images/admin/08-kmip-servers-and-trust.png)

### Make vCenter trust the key servers

Either per server or for a whole CA, on the **KMIP servers** tab:

- Row **⋮ → Trust its certificate…**: Rassvet asks the server for its certificate and shows the
  **Fingerprint**, subject, issuer and validity. Check the fingerprint with the key server's administrator,
  then click **Trust this certificate**.
- **Trust a CA certificate…**: paste the CA **Certificate (PEM)**; vCenter then trusts every KMIP server of the
  provider whose certificate this CA signed.

![Trust a KMIP server's certificate](../images/admin/08-trust-kmip-certificate.png)

### Make the key servers trust vCenter

On the **KMIP servers** tab, click **Make the servers trust vCenter…** and choose **How**:

| Choice | What happens |
|--------|--------------|
| **New self-signed certificate** | vCenter makes one; download it and upload it to the key servers (replaces the previous client certificate) |
| **New certificate signing request** | vCenter makes a CSR; have the key server's CA sign it |
| **Signed certificate from the CSR** | paste the certificate the CA signed |
| **Certificate and private key** | paste a pair the key server's vendor gave you (the key goes only to vCenter) |
| **Download vCenter's current certificate** | nothing changes on vCenter; use it for another key server |

When a certificate or CSR is produced, a dialog shows it with **Copy** and **Download**. The **Trust**
card on the **Overview** tab shows the **Client certificate** in use, and **Overall** the provider's
connection state.

### Manage servers

**Add server** on the **KMIP servers** tab (or **⋮ → Add KMIP server…** in the list) adds another server for
redundancy. A server's **⋮ → Edit…** changes the address, port, proxy or credentials (leave the password
empty to keep it; a server can't be renamed). **⋮ → Remove** removes a server; removing the last one means
vCenter can't get new keys or unlock encrypted VMs from this provider until a server is added again.

## The default key provider

New encryption (VMs, vTPMs) uses the default provider unless another is chosen. Choose **⋮ → Set as default**
on a provider, or **Set as default** on its page; VMs already encrypted keep their keys.

## How VMs use the key provider

On the VM page, **Others → Security and devices**:

- **Encrypt** asks for the **Key provider** (*Default (…)* or a named one), **What to encrypt** (*VM files and
  disks* or *VM files only*) and, for disks, the **Encryption storage policy** (e.g. *VM Encryption Policy*).
  The VM must be powered off and have no snapshots.
- **Add vTPM** needs EFI firmware. If the VM isn't encrypted yet, its files are encrypted in the same change
  with a key from the default key provider — so set a default first.

The dialog warns when a native key provider has no backup. Details are in
[VM hardware and settings](../workloads/04-vm-hardware-and-settings.md).

## Delete a key provider

**⋮ → Delete** (or **Delete** on the provider's page), then type the provider's name to confirm.

- **Native**: VMs and vTPMs encrypted with its keys can no longer be powered on or registered, unless the
  provider is restored from a backup.
- **Standard**: vCenter forgets its KMIP servers. The keys stay on the servers, but encrypted VMs can't be
  powered on until the provider is added again with the same name.

Key providers are on the Admin screens, and vCenter checks each change with your account's *Cryptographic
operations* privileges (see [Roles and permissions](07-roles-and-permissions.md)).
Passwords and private keys go only to the Rassvet server, which passes them to vCenter.
