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
the dialog from the tab's file if needed. Reference: `platforms/vsphere/Inventory.tsx` (`Clusters`),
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

## 4. Lists (`DataTable`)

Every list passes `tableId`, `noun`, `rowLabel`, `onRefresh`/`refreshing`, and `bulkActions` where
actions exist. Tables never scroll sideways: give columns `width` and `hideBelow`; long text is cut
with "…" unless the column sets `wrap: true`. Name cells are `font-medium` and link to the detail
page; IDs are `mono`. Every resource row has a ⋮ menu (hidden on rows without entries). The empty
text says what is missing and, when useful, how to add one ("No containers yet. Create one to
start uploading files.").

## 5. Dialogs and forms

`ActionDialog` / `PlatformAction` for one operation: title as a question or a verb phrase,
`submitLabel` repeats the verb ("Delete volume"), `done` toast after success, cached lists
refreshed. Size `sm` by default, `md`/`lg` for longer forms, `xl` only for editors. Fields stack
(the dialog body is `space-y-4`); two short fields side by side use `grid gap-4 sm:grid-cols-2`.
Hints under a field explain consequences, not the label. Destructive operations are `danger` and
name the object. Disabled actions give the reason (`disabled: "Power off the virtual machine
first"` in menus, `title` on buttons).

## 6. Text and spacing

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

## 7. Platforms and extensions

VMware pages (`ui/src/platforms/vcf`, `ui/src/platforms/vsphere`) and extension UIs follow this
file exactly like OpenStack pages; only the data hooks differ (`vs` / `vim` / `useAcross` /
`useVcenters`, `PlatformAction`). Platform-specific behaviour is chosen by `session.platform`,
never by hiding OpenStack code paths: changing a shared component must leave OpenStack pages as
they were (check them on `ui/mock/openstack`).

## 8. Checking a page

Run the page on the mock of its platform (`ui/mock/openstack`, `ui/mock/vcf`; see their
READMEs), at 390 px and at 1440 px: no sideways scroll, header actions wrap under the title,
the primary button opens the right dialog, every tab with a create action shows it in the header.
