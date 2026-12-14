import { tr } from "@/lib/i18n";
import type { PlatformSignInProps } from "../types";
import { UserPasswordForm } from "../UserPasswordForm";

/**
 * vCenter (vCenter Single Sign-On user, e.g. administrator@vsphere.local). Server side:
 * `crates/clients/vsphere`.
 */
export default function VsphereSignInForm(props: PlatformSignInProps) {
  return (
    <UserPasswordForm
      {...props}
      icon="server-cog"
      userPlaceholder="administrator@vsphere.local"
      userHint={tr("A vCenter Single Sign-On account, with its domain: user@vsphere.local or DOMAIN\\user.")}
    />
  );
}
