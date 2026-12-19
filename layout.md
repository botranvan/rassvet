# Rassvet UI layout guide

Every page, on every platform (OpenStack, vCenter, ESXi, VCF) and in every extension, is built
from the same pieces and laid out the same way. **The OpenStack pages are the reference**: when a
case is not written here, find the closest OpenStack page and copy its structure. Do not invent a
new arrangement, spacing or component for something an existing one already covers.

These rules apply without being asked again. Code review checks them; a page that breaks one is a
bug to fix, not a style choice.

## 1. Reuse first

Before writing markup, use what exists:

| Need | Use | Where |
|---|---|---|
| Page title, description, page actions | `PageHeader` | `components/ui.tsx` |
| Tabs (kept in the URL as `?tab=`) | `Tabs` + `useTab` | `components/ui.tsx`, `lib/useTab.ts` |
| Any list people search, sort, page or export | `DataTable` | `components/DataTable.tsx` |
| A few rows inside a card on a detail page | `SimpleTable` | `components/SimpleTable.tsx` |
| Boxed section with a title and its own actions | `Card` (`flush` for a table inside) | `components/ui.tsx` |
| Label / value rows | `Detail` inside `<dl>` | `components/ui.tsx` |
| Row and detail-page menus | `rowActions` / `ActionMenu variant="button"` with `MenuEntry[]` | `components/Menu.tsx` |
| One operation with confirm, toast, refresh | `ActionDialog` (OpenStack), `PlatformAction` (VMware: `scope` vcf / vsphere / nsx) | `components/ActionDialog.tsx`, `platforms/vcf/common.tsx` |
| Free-form dialog | `Dialog` / `ConfirmDialog` | `components/Dialog.tsx` |
| Bulk actions | `DataTable bulkActions` (runs `BulkActionDialog`) | `components/BulkActions.tsx` |
| Form field | `Field` + `Input` / `Textarea` / `Switch` / `Checkbox` | `components/ui.tsx` |
| Any choice from a list | `Picker` / `MultiPicker`; free text with suggestions: `ComboInput` | `components/Picker.tsx`, `components/ComboInput.tsx` |
| Errors | `ErrorNotice` | `components/ui.tsx` |
| State | `StatusDot` (real state only), `Badge` | `components/ui.tsx` |
| IDs, URLs, code | `Mono`, `CodeBlock` | `components/ui.tsx`, `components/CodeBlock.tsx` |
| Icons | `Icon name="…"` from the named registry | `components/icons.ts` (add a name there; never lucide dynamic icons) |
| Links that keep the admin view | `Link`, `useNavigate` | `components/Link.tsx` |
| Text | `tr()` / `trx()`, Vietnamese in `lib/i18n/vi.ts` | `lib/i18n` |
| Command palette hooks | `useNewParam` (`?new=1`), `findPath` (`?find=`), `ResourceKind`, `ExtensionUi.palette` | `lib/useTab.ts`, `lib/palette.ts`, `sdk/index.ts` |

Forbidden: native `<select>` / `<datalist>`, hand-built tables for lists, hand-built dialogs,
hard-coded colours outside the design tokens, prettier on existing files.

When two pages need the same block, move it into a shared component or hook (as
`useServerActions`, `useVolumeActions`, `useAcross`, `useManager` do) instead of copying it.

## 2. Page skeletons

### List page
```
PageHeader  title · description · actions = [picker?] [secondary…] [primary create]
ErrorNotice className="mb-4"
(notes / usage stats, if any)
DataTable   tableId · noun · rowLabel · onRefresh/refreshing · rowActions · bulkActions? · toolbar = filters only
dialogs
useNewParam(setCreating)   the header's create dialog also opens from `?new=1` (command palette)
```
Reference: `pages/network/QosPolicies.tsx`, `pages/storage/VolumeGroups.tsx`,
`pages/objectstore/Containers.tsx`; VMware: `platforms/vsphere/VirtualMachines.tsx`.

### List page with tabs
```
PageHeader  actions follow the active tab (the create button of that tab's list; none if it has none)
Tabs        className="mb-5"
per tab:    ErrorNotice + DataTable (toolbar = filters only)
```
State for the header button and its dialog lives in the page, not in the tab's component; export
the dialog from the tab's file if needed. `?tab=<id>&new=1` opens that tab's create dialog. Reference: `platforms/vsphere/Inventory.tsx` (`Clusters`),
`platforms/vsphere/Tags.tsx`, `platforms/vcf/Nsx.tsx` (`NsxGateways`).

### Detail page
```
back link   <Link to=list className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
              <Icon name="arrow-left" className="size-3.5" /> {list name}
PageHeader  title = resource name · description = one-line summary · actions = [secondary…] <ActionMenu variant="button" …/>
ErrorNotice className="mb-4"
Tabs        className="mb-5"  (overview first; counts in labels: "Snapshots (3)")
overview:   <div className="grid items-start gap-6 lg:grid-cols-2"> Card + Detail … </div>
other tabs: DataTable or Card flush; their add buttons in the table toolbar (secondary)
```
The ⋮ menu of the page holds the same entries as the row menu of the list (one hook builds both).
Reference: `pages/storage/VolumeDetail.tsx`, `pages/compute/InstanceDetail.tsx`.

### Overview / dashboard
Cards in `grid items-start gap-6`: `lg:grid-cols-2`, or `lg:grid-cols-[2fr_1fr]` for a main column
and a side column; tiles inside a card use `sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4`. A link in a
card's `actions` goes to the full list. Reference: `pages/Overview.tsx`, `platforms/Dashboard.tsx`.

### Wizard (multi-step create)
Own page, not a dialog: back link, `PageHeader`, step list beside the step body, Next / Back /
Create at the bottom. Reference: `pages/compute/Launch.tsx`, `platforms/vsphere/CreateVm.tsx`.

## 3. Where buttons go

| Action | Place | Variant |
|---|---|---|
| Main create of a list page (Create / New / Add / Import / Upload) | `PageHeader actions`, last (rightmost) | `primary`, `Icon` plus / upload |
| Other page-wide actions (import from URL, restore, install…) | `PageHeader actions`, before the primary | secondary (default) |
| Scope picker of the page (vCenter, NSX Manager, workload domain) | `PageHeader actions`, first | `Picker`, label beside it when there are several |
| Actions on one resource | row ⋮ (`rowActions`) and the detail page's `ActionMenu` | menu entries, `danger` for delete |
| Actions on selected rows | `bulkActions` | — |
| Add a child on a detail page / section (Attach volume, Add disk, Add rule) | `DataTable toolbar` of that section | secondary |
| Edit a card's values | `Card actions` | secondary, `className="h-8 px-2.5"` |
| Filters of a table | `DataTable toolbar` | `Picker size="sm"`, `Switch` |
| Dialog footer | Cancel, then submit | submit `primary`, or `danger` for destructive |

One primary button per page header at most. A table toolbar never holds a primary button or a
page's main create action.

## 4. Command palette (Ctrl/⌘ K)

Every page is reachable, and every main create action can be run, from the command palette on
every platform. A page or action that the palette cannot reach is not finished.

| Page element | What makes it reachable | Where |
|---|---|---|
| Page in the menu | Its nav item (server `nav.rs`, or the extension's routes): "Go to" lists it with its group; add search words for jargon (`ExtensionUi.palette.keywords`) | automatic |
| Main create action of a list page (the primary header button) | `useNewParam(open)` in the page, so `<list path>?new=1` (with `&tab=<id>` for a tab) opens the same dialog; plus a "Create …" entry: core in `components/CommandPalette.tsx` `actions` (gated by `session.platform` and the service / permission the button needs), extensions in `ExtensionUi.palette.actions` | `lib/useTab.ts`, `components/CommandPalette.tsx`, `sdk/index.ts` |
| Create that is its own page (wizard) | the "Create …" entry points to the wizard's path | `components/CommandPalette.tsx` |
| Resource with a detail page or a list row | a `ResourceKind` (`kind`, `icon`, `aliases`, `get` by ID and/or `search` / `list` by name, `path`, `view` / `services` gates): core in `lib/palette.ts` `CORE_RESOURCES`, extensions in `ExtensionUi.palette.resources`. `path` is the detail page, or `findPath(list, id)` when there is only a list | `lib/palette.ts` |
| List row found by ID | `DataTable` reads `?find=` and filters to the row (built in; server-paged lists use `findFilter`) | `components/DataTable.tsx`, `lib/useTab.ts` |

Rules:
- Palette labels are the button's own words ("Create tag", "New tier-1 gateway"), sentence case,
  through `tr()`, with English `keywords` for synonyms ("vm", "bucket", "firewall").
- An entry is shown only where its button would be enabled: same platform, service and admin
  checks. Platform-specific entries are switched on `session.platform`; OpenStack entries stay as
  they are.
- Admin-only pages and actions are found in the admin view; `path` is a project path and the
  palette maps it to its admin twin (`components/Link`), or `view: "admin"` limits the kind.
- A new resource kind is cheap to search: prefer the API's name filter (`search`), else a `list`
  cached for a minute; never fetch details per row.

## 5. Lists (`DataTable`)

Every list passes `tableId`, `noun`, `rowLabel`, `onRefresh`/`refreshing`, and `bulkActions` where
actions exist. Tables never scroll sideways: give columns `width` and `hideBelow`; long text is cut
with "…" unless the column sets `wrap: true`. Name cells are `font-medium` and link to the detail
page; IDs are `mono`. Every resource row has a ⋮ menu (hidden on rows without entries). The empty
text says what is missing and, when useful, how to add one ("No containers yet. Create one to
start uploading files.").

## 6. Dialogs and forms

`ActionDialog` / `PlatformAction` for one operation: title as a question or a verb phrase,
`submitLabel` repeats the verb ("Delete volume"), `done` toast after success, cached lists
refreshed. Size `sm` by default, `md`/`lg` for longer forms, `xl` only for editors. Fields stack
(the dialog body is `space-y-4`); two short fields side by side use `grid gap-4 sm:grid-cols-2`.
Hints under a field explain consequences, not the label. Destructive operations are `danger` and
name the object. Disabled actions give the reason (`disabled: "Power off the virtual machine
first"` in menus, `title` on buttons).

## 7. Text and spacing

- Sentence case everywhere, no all-caps. All UI text through `tr()`; add the Vietnamese line to
  `lib/i18n/vi.ts`.
- `PageHeader` descriptions explain the page and always wrap in full.
- Vertical rhythm: back link `mb-3`, header `mb-6` (built in), page tabs `mb-5`, notices and
  error blocks `mb-4`, card grids `gap-6`.
- Rows inside cards that sit next to other columns (e.g. the wizard's step list) use container
  queries (`@container` + `@3xl:` / `@max-3xl:`), not viewport breakpoints.
- Tabs: at most six visible, the rest go into the "Others" menu (built into `Tabs`); order the
  most used first.
- Colours come from the design tokens (see "Design system" in `PROJECT_CONTEXT.md`); admin mode is
  amber, status LEDs green / amber / red only for real state.

## 8. Platforms and extensions

VMware pages (`ui/src/platforms/vcf`, `ui/src/platforms/vsphere`) and extension UIs follow this
file exactly like OpenStack pages; only the data hooks differ (`vs` / `vim` / `useAcross` /
`useVcenters`, `PlatformAction`). Platform-specific behaviour is chosen by `session.platform`,
never by hiding OpenStack code paths: changing a shared component must leave OpenStack pages as
they were (check them on `ui/mock/openstack`).

## 9. Checking a page

Run the page on the mock of its platform (`ui/mock/openstack`, `ui/mock/vcf`; see their
READMEs), at 390 px and at 1440 px: no sideways scroll, header actions wrap under the title,
the primary button opens the right dialog, every tab with a create action shows it in the header.
Then press Ctrl K: the page is under "Go to", its "Create …" entry opens the same dialog (also
`<path>?new=1` typed in the address bar), and a resource's name or pasted ID finds it and lands on
its detail page or row.
