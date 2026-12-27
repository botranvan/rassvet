import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router";
import { PickerSearchAlways } from "@/components/Picker";
import { ErrorNotice } from "@/components/ui";
import { tr } from "@/lib/i18n";
import { loadExtensionRoutes, useExtensionRouteElements } from "@/extensions";
import AppShell from "@/layout/AppShell";
import { useNav, useSession } from "@/lib/session";
import { useDocumentTitle } from "@/lib/title";
import ChangePassword from "@/pages/account/ChangePassword";
import AdminOverview from "@/pages/admin/AdminOverview";
import Endpoints from "@/pages/admin/identity/Endpoints";
import ProjectDetail from "@/pages/admin/identity/ProjectDetail";
import Projects from "@/pages/admin/identity/Projects";
import Roles from "@/pages/admin/identity/Roles";
import UserDetail from "@/pages/admin/identity/UserDetail";
import Users from "@/pages/admin/identity/Users";
import ApiAccess from "@/pages/identity/ApiAccess";
import AppCredentials from "@/pages/identity/AppCredentials";
import ImageDetail from "@/pages/images/ImageDetail";
import ImageList from "@/pages/images/ImageList";
import Login from "@/pages/Login";
import { VolumeTypes } from "@/pages/admin/AdminStorageNetwork";
import { IpAvailabilityPage, NetworkAgents } from "@/pages/admin/network/NetworkAdmin";
import NdpProxies from "@/pages/admin/network/NdpProxies";
import { Hypervisors } from "@/pages/admin/compute/Capacity";
import Flavors from "@/pages/admin/compute/Flavors";
import FlavorDetail from "@/pages/admin/compute/FlavorDetail";
import { Aggregates, ComputeServices } from "@/pages/admin/compute/ComputeAdmin";
import { HostDetail } from "@/pages/admin/compute/Maintenance";
import Cleanup from "@/pages/operations/Cleanup";
import Terraform from "@/pages/operations/Terraform";
import Ec2Credentials from "@/pages/identity/Ec2Credentials";
import { Domains, Regions } from "@/pages/admin/identity/DomainsRegions";
import Federation from "@/pages/admin/identity/Federation";
import Quotas from "@/pages/admin/Quotas";
import Usage from "@/pages/compute/Usage";
import InstanceDetail from "@/pages/compute/InstanceDetail";
import Instances from "@/pages/compute/Instances";
import KeyPairs from "@/pages/compute/KeyPairs";
import Launch from "@/pages/compute/Launch";
import FloatingIps from "@/pages/network/FloatingIps";
import QosPolicies, { QosPolicyDetail } from "@/pages/network/QosPolicies";
import SubnetPools, { SubnetPoolDetail } from "@/pages/network/SubnetPools";
import Secrets, { SecretDetail } from "@/pages/keymanager/Secrets";
import SecretContainers, { SecretContainerDetail } from "@/pages/keymanager/Containers";
import Orders from "@/pages/keymanager/Orders";
import KeyManagerQuotas from "@/pages/admin/keymanager/Quotas";
import ObjectContainers from "@/pages/objectstore/Containers";
import ObjectBrowser from "@/pages/objectstore/Browser";
import ObjectStorageAdmin from "@/pages/admin/objectstore/ObjectStorage";
import Rbac from "@/pages/network/Rbac";
import Topology from "@/pages/network/Topology";
import Trunks, { TrunkDetail } from "@/pages/network/Trunks";
import Networks, { NetworkDetail } from "@/pages/network/Networks";
import Routers, { RouterDetail } from "@/pages/network/Routers";
import SecurityGroups, { SecurityGroupDetail } from "@/pages/network/SecurityGroups";
import Backends from "@/pages/admin/storage/Backends";
import GroupTypes from "@/pages/admin/storage/GroupTypes";
import QosSpecs from "@/pages/admin/storage/QosSpecs";
import VolumeTypeDetail from "@/pages/admin/storage/VolumeTypeDetail";
import Backups from "@/pages/storage/Backups";
import Snapshots from "@/pages/storage/Snapshots";
import Transfers from "@/pages/storage/Transfers";
import VolumeGroups, { GroupSnapshotDetail, GroupSnapshots, VolumeGroupDetail } from "@/pages/storage/VolumeGroups";
import VolumeDetail from "@/pages/storage/VolumeDetail";
import Volumes from "@/pages/storage/Volumes";
import ServerGroups from "@/pages/compute/ServerGroups";
import FlavorList from "@/pages/compute/FlavorList";
import Ports from "@/pages/network/Ports";
import Profile from "@/pages/account/Profile";
import Groups, { GroupDetail } from "@/pages/admin/identity/Groups";
import AvailabilityZones from "@/pages/admin/compute/AvailabilityZones";
import AggregateDetail from "@/pages/admin/compute/AggregateDetail";
import Metadefs, { MetadefDetail } from "@/pages/admin/compute/Metadefs";
import NotBuilt from "@/pages/NotBuilt";
import Overview from "@/pages/Overview";
import PlatformOverview from "@/platforms/Overview";
import VirtualMachines from "@/platforms/vsphere/VirtualMachines";
import VmDetail from "@/platforms/vsphere/VmDetail";
import { HostDetail as VsHostDetail } from "@/platforms/vsphere/HostDetail";
import { ClusterDetail as VsClusterDetail } from "@/platforms/vsphere/ClusterDetail";
import { VcenterCertificates as VsCertificates } from "@/platforms/vsphere/VcenterCertificates";
import { ApplianceSettings as VsAppliance } from "@/platforms/vsphere/ApplianceSettings";
import { NsxFirewall, NsxFirewallPolicy, NsxGateways, NsxSegments } from "@/platforms/vcf/Nsx";
import { KeyProviderDetail as VsKeyProviderDetail, KeyProviders as VsKeyProviders } from "@/platforms/vsphere/KeyProviders";
import CreateVm from "@/platforms/vsphere/CreateVm";
import { Datastores as VsDatastores, Networks as VsNetworks, Templates as VsTemplates } from "@/platforms/vsphere/Resources";
import { LibraryDetail as VsLibraryDetail } from "@/platforms/vsphere/Libraries";
import { Clusters as VsClusters, Hosts as VsHosts, ResourcePools as VsResourcePools } from "@/platforms/vsphere/Inventory";
import VsTags from "@/platforms/vsphere/Tags";
import { Alarms as VsAlarms, RecentTasks as VsRecentTasks, SnapshotReport as VsSnapshotReport } from "@/platforms/vsphere/Monitoring";
import VsFolders, { FolderDetail as VsFolderDetail } from "@/platforms/vsphere/Folders";
import { DatastoreDetail as VsDatastoreDetail } from "@/platforms/vsphere/DatastoreDetail";
import VsRoles, { RoleDetail as VsRoleDetail } from "@/platforms/vsphere/Roles";
import { CustomizationSpecs as VsCustomizationSpecs, StoragePolicies as VsStoragePolicies } from "@/platforms/vsphere/Policies";
import { CustomizationSpecDetail as VsCustomizationSpecDetail } from "@/platforms/vsphere/Specs";
import { AlarmDefinitions as VsAlarmDefinitions, DatastoreClusterDetail as VsDatastoreClusterDetail, DatastoreClusters as VsDatastoreClusters, StoragePolicyDetail as VsStoragePolicyDetail } from "@/platforms/vsphere/PolicyAdmin";
import { Clusters as VcfClusters, DomainDetail as VcfDomainDetail, Domains as VcfDomains, Hosts as VcfHosts } from "@/platforms/vcf/Inventory";
import { ClusterImages as VcfClusterImages, HealthChecks as VcfHealth, Licenses as VcfLicenses, PrecheckDetail as VcfPrecheckDetail, SystemSettings as VcfSettings, Upgrades as VcfUpgrades, Users as VcfUsers } from "@/platforms/vcf/Admin";
import { Backups as VcfBackups, Certificates as VcfCertificates, Passwords as VcfPasswords } from "@/platforms/vcf/Security";
import { BundleDetail as VcfBundleDetail, Bundles as VcfBundles, EdgeClusters as VcfEdgeClusters, NetworkPools as VcfNetworkPools, NsxManagers as VcfNsx, TaskDetail as VcfTaskDetail, Tasks as VcfTasks, Vcenters as VcfVcenters } from "@/platforms/vcf/Resources";

/** VMware screens that are admin screens (served under /admin). */
const VMWARE_ADMIN_PATHS = [
  "vsphere/clusters",
  "vsphere/hosts",
  "vsphere/resource-pools",
  "vsphere/datastore-clusters",
  "vsphere/alarm-definitions",
  "vsphere/roles",
  "vsphere/key-providers",
  "vsphere/certificates",
  "vsphere/appliance",
  "vcf",
];

/** The same path under /admin (keeps the query). */
function ToAdmin() {
  const loc = useLocation();
  return <Navigate to={`/admin${loc.pathname}${loc.search}`} replace />;
}

export default function App() {
  const session = useSession();

  if (session.isPending) return <Splash />;
  if (session.error)
    return (
      <div className="mx-auto max-w-md p-10">
        <ErrorNotice error={session.error} />
      </div>
    );
  if (!session.data) return <Login />;
  return <Authed session={session.data} />;
}

function Authed({ session }: { session: NonNullable<ReturnType<typeof useSession>["data"]> }) {
  // The tab's title follows the cloud it is signed in to (and moves with it).
  useDocumentTitle(session.cloud.name);
  const nav = useNav(true);
  const extIds = nav.data?.extensions.map((e) => e.id) ?? [];
  const exts = useQuery({
    queryKey: ["extension-routes", extIds],
    queryFn: () => loadExtensionRoutes(extIds),
    enabled: nav.isSuccess,
    staleTime: Infinity,
  });
  const extRoutes = useExtensionRouteElements(exts.data ?? [], session.is_admin);

  // vCenter, ESXi, VCF: their own pages, none of OpenStack's. As there, the user screens at
  // the top and the infrastructure under /admin, for the platform's admins only.
  if (session.platform !== "openstack")
    return (
      <PickerSearchAlways value>
      <Routes>
        <Route element={<AppShell session={session} />}>
          <Route index element={<PlatformOverview session={session} />} />
          <Route path="vsphere/vms" element={<VirtualMachines />} />
          <Route path="vsphere/vms/new" element={<CreateVm />} />
          <Route path="vsphere/vms/:vc/:vm" element={<VmDetail />} />
          <Route path="vsphere/templates" element={<VsTemplates />} />
          <Route path="vsphere/templates/libraries/:vc/:library" element={<VsLibraryDetail />} />
          <Route path="vsphere/datastores" element={<VsDatastores />} />
          <Route path="vsphere/datastores/:vc/:datastore" element={<VsDatastoreDetail />} />
          <Route path="vsphere/networks" element={<VsNetworks />} />
          <Route path="vsphere/tags" element={<VsTags />} />
          <Route path="vsphere/alarms" element={<VsAlarms />} />
          <Route path="vsphere/tasks" element={<VsRecentTasks />} />
          <Route path="vsphere/folders" element={<VsFolders />} />
          <Route path="vsphere/folders/:vc/:folder" element={<VsFolderDetail />} />
          <Route path="vsphere/snapshots" element={<VsSnapshotReport />} />
          <Route path="vsphere/storage-policies" element={<VsStoragePolicies />} />
          <Route path="vsphere/storage-policies/:vc/:policy" element={<VsStoragePolicyDetail />} />
          <Route path="vsphere/customization-specs" element={<VsCustomizationSpecs />} />
          <Route path="vsphere/customization-specs/:vc/:name" element={<VsCustomizationSpecDetail />} />
          {/* Extensions that serve VMware clouds (e.g. vks). */}
          {extRoutes}
          <Route path="admin" element={session.is_admin ? <Outlet /> : <Navigate to="/" replace />}>
            <Route index element={<PlatformOverview session={session} admin />} />
            <Route path="vsphere/clusters" element={<VsClusters />} />
            <Route path="vsphere/clusters/:vc/:cluster" element={<VsClusterDetail />} />
            <Route path="vsphere/hosts" element={<VsHosts />} />
            <Route path="vsphere/hosts/:vc/:host" element={<VsHostDetail />} />
            <Route path="vsphere/resource-pools" element={<VsResourcePools />} />
            <Route path="vsphere/datastore-clusters" element={<VsDatastoreClusters />} />
            <Route path="vsphere/datastore-clusters/:vc/:pod" element={<VsDatastoreClusterDetail />} />
            <Route path="vsphere/alarm-definitions" element={<VsAlarmDefinitions />} />
            <Route path="vsphere/roles" element={<VsRoles />} />
            <Route path="vsphere/roles/:vc/:role" element={<VsRoleDetail />} />
            <Route path="vsphere/key-providers" element={<VsKeyProviders />} />
            <Route path="vsphere/key-providers/:vc/:provider" element={<VsKeyProviderDetail />} />
            <Route path="vsphere/certificates" element={<VsCertificates />} />
            <Route path="vsphere/appliance" element={<VsAppliance />} />
            {session.platform === "vcf" && (
              <>
                <Route path="vcf/domains" element={<VcfDomains />} />
                <Route path="vcf/domains/:id" element={<VcfDomainDetail />} />
                <Route path="vcf/clusters" element={<VcfClusters />} />
                <Route path="vcf/hosts" element={<VcfHosts />} />
                <Route path="vcf/network-pools" element={<VcfNetworkPools />} />
                <Route path="vcf/edge-clusters" element={<VcfEdgeClusters />} />
                <Route path="vcf/nsx/segments" element={<NsxSegments />} />
                <Route path="vcf/nsx/gateways" element={<NsxGateways />} />
                <Route path="vcf/nsx/firewall" element={<NsxFirewall />} />
                <Route path="vcf/nsx/firewall/:policy" element={<NsxFirewallPolicy />} />
                <Route path="vcf/vcenters" element={<VcfVcenters />} />
                <Route path="vcf/nsx-managers" element={<VcfNsx />} />
                <Route path="vcf/certificates" element={<VcfCertificates />} />
                <Route path="vcf/passwords" element={<VcfPasswords />} />
                <Route path="vcf/backups" element={<VcfBackups />} />
                <Route path="vcf/bundles" element={<VcfBundles />} />
                <Route path="vcf/bundles/:id" element={<VcfBundleDetail />} />
                <Route path="vcf/upgrades" element={<VcfUpgrades />} />
                <Route path="vcf/upgrades/prechecks/:id" element={<VcfPrecheckDetail />} />
                <Route path="vcf/cluster-images" element={<VcfClusterImages />} />
                <Route path="vcf/health" element={<VcfHealth />} />
                <Route path="vcf/licenses" element={<VcfLicenses />} />
                <Route path="vcf/users" element={<VcfUsers />} />
                <Route path="vcf/settings" element={<VcfSettings />} />
                <Route path="vcf/tasks" element={<VcfTasks />} />
                <Route path="vcf/tasks/:id" element={<VcfTaskDetail />} />
              </>
            )}
          </Route>
          {/* Admin screens linked by their old paths (and from other pages): under /admin now. */}
          {VMWARE_ADMIN_PATHS.map((p) => (
            <Route key={p} path={`${p}/*`} element={<ToAdmin />} />
          ))}
          {/* Unknown paths go home, but only once extension routes are known (an /ext/ link must not be lost). */}
          <Route path="*" element={nav.isSuccess && exts.isSuccess ? <Navigate to="/" replace /> : <p className="text-sm text-muted">{tr("Loading…")}</p>} />
        </Route>
      </Routes>
      </PickerSearchAlways>
    );

  return (
    <Routes>
      <Route element={<AppShell session={session} />}>
        <Route index element={<Overview session={session} />} />
        <Route path="compute/instances" element={<Instances />} />
        <Route path="compute/instances/launch" element={<Launch />} />
        <Route path="compute/instances/:id" element={<InstanceDetail />} />
        <Route path="compute/keypairs" element={<KeyPairs />} />
        <Route path="compute/flavors" element={<FlavorList />} />
        <Route path="compute/instance-snapshots" element={<ImageList snapshots />} />
        <Route path="compute/server-groups" element={<ServerGroups />} />
        <Route path="compute/usage" element={<Usage />} />
        <Route path="operations/cleanup" element={<Cleanup />} />
        <Route path="operations/terraform" element={<Terraform />} />
        <Route path="identity/ec2-credentials" element={<Ec2Credentials />} />
        <Route path="storage/volumes" element={<Volumes />} />
        <Route path="storage/volumes/:id" element={<VolumeDetail />} />
        <Route path="storage/snapshots" element={<Snapshots />} />
        <Route path="storage/backups" element={<Backups />} />
        <Route path="storage/groups" element={<VolumeGroups />} />
        <Route path="storage/groups/:id" element={<VolumeGroupDetail />} />
        <Route path="storage/group-snapshots" element={<GroupSnapshots />} />
        <Route path="storage/group-snapshots/:id" element={<GroupSnapshotDetail />} />
        <Route path="storage/transfers" element={<Transfers />} />
        <Route path="network/networks" element={<Networks />} />
        <Route path="network/networks/:id" element={<NetworkDetail />} />
        <Route path="network/routers" element={<Routers />} />
        <Route path="network/routers/:id" element={<RouterDetail />} />
        <Route path="network/security-groups" element={<SecurityGroups />} />
        <Route path="network/security-groups/:id" element={<SecurityGroupDetail />} />
        <Route path="network/floating-ips" element={<FloatingIps />} />
        <Route path="network/ports" element={<Ports />} />
        <Route path="network/subnet-pools" element={<SubnetPools />} />
        <Route path="network/subnet-pools/:id" element={<SubnetPoolDetail />} />
        <Route path="key-manager/secrets" element={<Secrets />} />
        <Route path="key-manager/secrets/:id" element={<SecretDetail />} />
        <Route path="key-manager/containers" element={<SecretContainers />} />
        <Route path="key-manager/containers/:id" element={<SecretContainerDetail />} />
        <Route path="key-manager/orders" element={<Orders />} />
        <Route path="object-store/containers" element={<ObjectContainers />} />
        <Route path="object-store/containers/:container" element={<ObjectBrowser />} />
        <Route path="network/topology" element={<Topology />} />
        <Route path="network/trunks" element={<Trunks />} />
        <Route path="network/trunks/:id" element={<TrunkDetail />} />
        {/* QoS (networks, ports, routers) is for admins only; others don't see it anywhere. */}
        {session.is_admin && <Route path="network/qos" element={<QosPolicies />} />}
        {session.is_admin && <Route path="network/qos/:id" element={<QosPolicyDetail />} />}
        <Route path="network/rbac" element={<Rbac />} />
        <Route path="compute/images" element={<ImageList />} />
        <Route path="compute/images/:id" element={<ImageDetail />} />
        <Route path="identity/application-credentials" element={<AppCredentials />} />
        <Route path="identity/api-access" element={<ApiAccess />} />
        <Route path="account/password" element={<ChangePassword />} />
        <Route path="account/profile" element={<Profile />} />
        {session.is_admin ? (
          <Route path="admin">
            <Route index element={<AdminOverview />} />
            <Route path="identity/projects" element={<Projects />} />
            <Route path="identity/projects/:id" element={<ProjectDetail />} />
            <Route path="identity/users" element={<Users />} />
            <Route path="identity/users/:id" element={<UserDetail />} />
            <Route path="identity/roles" element={<Roles />} />
            <Route path="identity/groups" element={<Groups />} />
            <Route path="identity/groups/:id" element={<GroupDetail />} />
            <Route path="identity/endpoints" element={<Endpoints />} />
            <Route path="identity/domains" element={<Domains />} />
            <Route path="identity/regions" element={<Regions />} />
            <Route path="identity/federation" element={<Federation />} />
            <Route path="quotas" element={<Quotas />} />
            <Route path="compute/images" element={<ImageList admin />} />
            <Route path="compute/instance-snapshots" element={<ImageList admin snapshots />} />
            <Route path="compute/metadata-definitions" element={<Metadefs />} />
            <Route path="compute/metadata-definitions/:ns" element={<MetadefDetail />} />
            <Route path="compute/instances" element={<Instances admin />} />
            <Route path="compute/instances/:id" element={<InstanceDetail admin />} />
            <Route path="compute/flavors" element={<Flavors />} />
            <Route path="compute/flavors/:id" element={<FlavorDetail />} />
            <Route path="compute/services" element={<ComputeServices />} />
            {/* Host maintenance lives in Hypervisors now; old links still work. */}
            <Route path="compute/maintenance" element={<Navigate to="/admin/compute/hypervisors" replace />} />
            <Route path="compute/maintenance/:host" element={<MovedHost />} />
            <Route path="operations/cleanup" element={<Cleanup admin />} />
            <Route path="compute/aggregates" element={<Aggregates />} />
            <Route path="compute/aggregates/:id" element={<AggregateDetail />} />
            <Route path="compute/availability-zones" element={<AvailabilityZones />} />
            <Route path="compute/server-groups" element={<ServerGroups admin />} />
            <Route path="compute/usage" element={<Usage admin />} />
            <Route path="compute/hypervisors" element={<Hypervisors />} />
            <Route path="compute/hypervisors/:host" element={<HostDetail />} />
            <Route path="storage/volumes" element={<Volumes admin />} />
            <Route path="storage/volumes/:id" element={<VolumeDetail />} />
            <Route path="storage/backups" element={<Backups admin />} />
            <Route path="storage/groups" element={<VolumeGroups admin />} />
            <Route path="storage/groups/:id" element={<VolumeGroupDetail />} />
            <Route path="storage/group-snapshots" element={<GroupSnapshots admin />} />
            <Route path="storage/group-snapshots/:id" element={<GroupSnapshotDetail />} />
            <Route path="storage/volume-types" element={<VolumeTypes />} />
            <Route path="storage/volume-types/:id" element={<VolumeTypeDetail />} />
            <Route path="storage/qos" element={<QosSpecs />} />
            <Route path="storage/group-types" element={<GroupTypes />} />
            <Route path="storage/backends" element={<Backends />} />
            <Route path="network/agents" element={<NetworkAgents />} />
            <Route path="network/networks" element={<Networks admin />} />
            <Route path="network/networks/:id" element={<NetworkDetail />} />
            <Route path="network/routers" element={<Routers admin />} />
            <Route path="network/routers/:id" element={<RouterDetail />} />
            <Route path="network/security-groups" element={<SecurityGroups admin />} />
            <Route path="network/security-groups/:id" element={<SecurityGroupDetail />} />
            <Route path="network/ports" element={<Ports admin />} />
            <Route path="network/subnet-pools" element={<SubnetPools admin />} />
            <Route path="network/subnet-pools/:id" element={<SubnetPoolDetail admin />} />
            <Route path="key-manager/quotas" element={<KeyManagerQuotas />} />
            <Route path="object-store" element={<ObjectStorageAdmin />} />
            <Route path="network/trunks/:id" element={<TrunkDetail />} />
            <Route path="network/ip-availability" element={<IpAvailabilityPage />} />
            <Route path="network/floating-ips" element={<FloatingIps admin />} />
            <Route path="network/ndp-proxies" element={<NdpProxies />} />
            <Route path="network/qos" element={<QosPolicies admin />} />
            <Route path="network/qos/:id" element={<QosPolicyDetail admin />} />
            <Route path="network/rbac" element={<Rbac admin />} />
            <Route path="compute/images/:id" element={<ImageDetail admin />} />
            <Route path="*" element={<NotBuilt />} />
          </Route>
        ) : (
          <Route path="admin/*" element={<Navigate to="/" replace />} />
        )}
        {extRoutes}
        <Route path="*" element={<NotBuilt />} />
      </Route>
    </Routes>
  );
}

/** /admin/compute/maintenance/<host>?… → /admin/compute/hypervisors/<host>?… */
function MovedHost() {
  const { host = "" } = useParams();
  return <Navigate to={`/admin/compute/hypervisors/${encodeURIComponent(host)}${window.location.search}`} replace />;
}

function Splash() {
  return (
    <div className="grid h-full place-items-center bg-rack">
      <img src="/favicon.svg" alt="" className="size-10 animate-pulse" />
    </div>
  );
}
