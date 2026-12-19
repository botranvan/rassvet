# Certificates, passwords and backups

## Use case

Auditors want the VCF components to present certificates from the company CA and the service-account
passwords to change regularly; operations wants SDDC Manager backed up to a server off the appliance. These
tasks are on **SDDC Manager → Certificates** and, on the **Management** menu, **vCenter certificates**,
**Passwords** and **Backups**.

## SDDC Manager certificates

**SDDC Manager → Certificates** has three tabs: **Certificates**, **CSRs** and **Certificate authority**. The
first two work on one workload domain: choose it in the **Workload domain** selector at the top right.

The **Certificates** tab shows the certificates of the domain's SDDC Manager, vCenter Server and NSX Manager.
Columns: **Issued to**, **Component**, **Issued by**, **Valid until**, **Expires in** (amber under 30 days) and
**Status**. **▸** in front of a certificate shows its subject, issuer, validity, alternative names, serial
number, thumbprint and key size, and the PEM with copy and download. A row's **⋮** starts **Generate CSR**,
**Generate certificate**, **Install certificate** or **Upload signed certificate** for that component alone;
the buttons above the table do the same for several components.

![SDDC Manager certificates of a workload domain](../images/admin/09-sddc-certificates.png)

### 1. Configure the certificate authority

1. Open the **Certificate authority** tab. It has a card for the **Microsoft CA** (an Active Directory
   Certificate Services server) and one for the **OpenSSL CA** (built into SDDC Manager), with the settings
   of the one that is configured, or *Not configured*.
2. Click **Configure** on the card. For Microsoft enter the **Server URL** (e.g.
   `https://ca01.rainpole.io/certsrv`), **Template**, **User** and **Password**; for OpenSSL the
   **Common name**, **Country (2 letters)**, **State**, **Locality**, **Organization** and
   **Organizational unit**.
3. Click **Save**. The password is sent once to SDDC Manager, which keeps it.

**Reconfigure** on a configured CA changes only the template (Microsoft) or the common name (OpenSSL).
**Remove** removes a CA; installed certificates stay.

![Certificate authority tab](../images/admin/09-certificate-authority.png)

### 2. Generate CSRs

1. On the **CSRs** tab, click **Generate CSRs** and tick the components (all are ticked).
2. Fill in **Country (2 letters)**, **State**, **Locality**, **Organization**, **Organizational unit**,
   optionally **Email (optional)**, and choose the **Key size** (RSA 2048, 3072 or 4096).
3. Click **Generate** and follow the task under **SDDC Manager → Tasks**.

![Generate CSRs dialog](../images/admin/09-generate-csrs.png)

The private keys stay in SDDC Manager. The **CSRs** tab lists the requests by **Component** and **Type**:
**▸** shows a request with copy and download, and **⋮ → Copy CSR** copies it.

### 3a. Let SDDC Manager get them signed

1. Click **Generate certificates**, choose the **Certificate authority** and the components, then **Generate**.
   SDDC Manager sends the CSRs to the CA and keeps the signed certificates.
2. Click **Install certificates**, tick the components and click **Install**. Their services restart;
   sessions to them drop for a few minutes.

### 3b. Or upload certificates you had signed

1. Copy a CSR from the **CSRs** tab to your CA.
2. Click **Upload signed certificate**, choose the **Component**, paste the **Signed certificate (PEM)** and
   the **CA certificate chain (PEM)**. Don't paste a private key — the dialog refuses it.
3. Click **Validate and install**. SDDC Manager checks the certificate against the CSR's key first, then
   installs it.

## vCenter certificates

**Management → vCenter certificates** (on a plain vCenter cloud: **Management → Certificates**) works on one
vCenter at a time; pick it at the top right when there are several.

The **Machine SSL certificate** card shows the certificate browsers and API clients see: **Subject**,
**Issuer**, **Valid from**, **Expires** (with days left), **Alternative names**, **Signature** and
**Thumbprint**. Its actions:

![vCenter certificates](../images/admin/09-vcenter-certificates.png)

- **Renew** — VMCA signs a new certificate with the same subject, **Valid for (days)** 1–730. Only
  VMCA-signed certificates can be renewed.
- **Replace with VMCA certificate** — enter **Organization**, **City**, **State or province**,
  **Country code**, **Email** and optionally **Common name (optional)** (defaults to the vCenter name),
  **Organizational unit (optional)** and **Alternative names (optional)**.
- **Replace with custom certificate** — paste the **Certificate (PEM)**, its **Private key (PEM)** (sent to
  vCenter only; Rassvet does not keep it) and, if vCenter doesn't trust your CA yet, the
  **Root and intermediate certificates (PEM, optional)**.

![Renew the machine SSL certificate](../images/admin/09-renew-machine-ssl.png)

> Each of the three restarts the vCenter services: vCenter and this page are unavailable for several minutes.
> Plan it in a maintenance window.

The **Trusted root chain** list holds the root certificates vCenter trusts. **Add root certificate** takes a
**Certificate chain (PEM)** (root first, then intermediates) and an optional **ID (optional)**;
**▸** in front of a chain shows its certificates as PEM, each with copy and download; **⋮ → Remove** makes
vCenter stop trusting certificates signed by that authority, so connections to servers that use them fail.

## Passwords

**Management → Passwords** has two tabs. **Accounts** lists the accounts SDDC Manager manages on every
component: **Component**, **Type**, **Account**, **Kind**, **Workload domain**, **Auto-rotate** and
**Changed**. Filter by component type with the selector in the toolbar. Passwords are never shown in Rassvet: look them up in SDDC Manager when
you need one.

![Passwords with four accounts selected](../images/admin/09-passwords.png)

### Rotate passwords now

1. Tick the accounts and choose **Rotate** in the bulk bar, or choose **⋮ → Rotate** on one account.
2. Confirm. SDDC Manager sets a new random password on each component and keeps it.

> Integrations that use these accounts with a stored password stop working until they get the new one.

### Rotate automatically

Tick the accounts and choose **Auto-rotate…** (or **⋮ → Auto-rotate…** on one account), keep
**Rotate automatically** on and set **Every (days)**
(1–365), or turn it off. The **Auto-rotate** column shows the policy.

![Auto-rotate dialog](../images/admin/09-auto-rotate.png)

Service accounts are managed by SDDC Manager and are skipped by both actions. Rassvet only offers rotation,
so no password is ever typed into or sent from the browser.

The **Rotation tasks** tab shows recent rotations: **Task**, **Status**, **Accounts** (how many),
**Created** and **ID**; it refreshes every 15 seconds. **▸** lists each account of the task with its
status. **⋮ → Cancel task** stops a task that didn't succeed: accounts already rotated keep their new
password, the others keep their current one.

## Backups

**Management → Backups** configures file-based backups of SDDC Manager to an SFTP server, encrypted with a
passphrase. vCenter Server and NSX Manager backups are set in those products.

![Backups](../images/admin/09-backups.png)

### Configure the backup location

1. Click **Configure backups** (later: **Change location**).
2. Enter the **SFTP server**, **Port** (22), **Directory** (an absolute path, e.g. `/backups/sfo-vcf01`),
   the server's **SSH fingerprint (SHA-256)**, and the **User** and **Password**.
3. Enter the **Encryption passphrase** twice (12+ characters, an upper case letter, two digits and a special
   character).
4. Click **Save** and follow the task.

> The password and passphrase are sent once to SDDC Manager and never shown again. Keep the passphrase:
> restoring needs it.

### Schedule and retention

Click **Edit schedule**:

1. **Scheduled backups** on or off; **Frequency** *On chosen days* (tick the days, set **Hour (0–23)** and
   **Minute (0–59)**) or *Every hour* (set the minute).
2. **Also back up after every change SDDC Manager makes**.
3. Retention: **Latest to keep**, **Hourly for (days)** and **Daily for (days)**.
4. Click **Save**.

![Backup schedule dialog](../images/admin/09-backup-schedule.png)

The **Location** and **Schedule** cards show the current settings. **Back up now** starts a backup at once;
follow it in **SDDC Manager → Tasks**.

These pages are on the Admin screens and the SDDC Manager or vCenter checks each change with your account (see
[Roles and permissions](07-roles-and-permissions.md));
for SDDC Manager users and other settings see
[SDDC Manager administration](12-sddc-manager-administration.md).
