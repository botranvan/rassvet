# Monitoring (instances and physical servers)

## Use case

You want project users to see how their instances are doing, and you want dashboards of your physical
servers in the same place. The **Monitors** extension reads metrics from Prometheus or any compatible API
(VictoriaMetrics, Thanos, Mimir), typically written by Telegraf. What it shows is up to you: dashboards and
panels are PromQL queries in YAML files, much like a simplified Grafana dashboard.

Project users get **Monitoring → Instance monitors** for their own project. Admins also get **Instance
monitors** for every project and **Physical server monitors** in the admin view.

![Physical server monitors](../images/admin/physical-server-monitors.png)

## Who sees what

| | Project user | Admin (`admin` role) |
|---|---|---|
| Instance dashboards | Only their token's project | Any project, or every project at once |
| Physical server dashboards | No | Yes |
| How far back | 60 days (`project_max_range_days`) | 1 year (`admin_max_range_days`) |

Rassvet enforces these rules on the server. The browser never sends PromQL. It picks a dashboard, a panel
and an instance or server, and Rassvet fills the panel's query. `$project_id` is always the project of the
user's token, whatever the browser asks for. Requests for physical dashboards or for older data are
refused.

Panel files are checked when they're loaded, and a file that breaks one of these rules is refused:

- In instance dashboards, **every series selector** of a query (and of a query variable) must match
  `project_id="$project_id"` or `project_id=~"$project_id"`, and no metric may be used without a selector
  (`sum(foo)` is refused, `sum(foo{project_id="$project_id"})` is fine). A forgotten or negated filter
  (`project_id!="$project_id"`) can't show other projects' data.
- Query variables are chosen in the browser, so they may only be used **inside double-quoted strings**
  (`label="$name"` or `label=~"$name"`), where their values are escaped. `topk($n, …)`, `'$name'` or
  `[$name]` are refused.

Prometheus's own error messages can quote a panel's query; project users get a general message instead,
and the details go to Rassvet's log. Answers larger than 64 MiB are refused.

## Dashboards and panels

Point `monitor_panels_paths` at a directory (or files) and put YAML files there. Rassvet reads every
`*.yaml` / `*.yml` file of a directory in name order (not subdirectories) and picks up changes within about
ten seconds: no restart is needed. If a changed file is broken, Rassvet logs the error and keeps showing the
previous dashboards. At startup a broken file stops Rassvet with the file, dashboard and panel at fault.

Without `monitor_panels_paths`, Rassvet uses its built-in panels,
[`extensions/monitors/panels/default.yaml`](../../../extensions/monitors/panels/default.yaml). Copy that file
into your directory to start from it. Once the setting is there, only your files are used.

```sh
mkdir -p /etc/rassvet/monitor-panels
cp extensions/monitors/panels/default.yaml /etc/rassvet/monitor-panels/00-default.yaml
```

Each file is a list of dashboards. Entries with the same `dashboard` key, in one file or several, are
merged into one page, so you can keep the defaults in one file and add panels in another:

```yaml
- dashboard: cloud-infras            # the page's key
  title: Infrastructure VMs          # optional, defaults to the key
  kind: instance                     # optional: instance | physical
  variables:                         # optional: the dashboard's own variables
    - monitor: cloud-infras
    - db: public-infras
  discover: 'libvirt_memory_total{monitor="$monitor",db="$db",project_id=~"$project_id"}'
  panels:
    - name: cpu                      # unique within the dashboard
      description: CPU Monitors      # shown as the title when there's no `title`
      unit: percent
      queries:
        - query: >-
            100 * (sum(rate(libvirt_cpu_user{monitor="$monitor",db="$db",project_id="$project_id",guest_id="$guest_id"}[$__rate_interval]))
            + sum(rate(libvirt_cpu_system{monitor="$monitor",db="$db",project_id="$project_id",guest_id="$guest_id"}[$__rate_interval]))) / 1e9
            / max(libvirt_cpu_number{monitor="$monitor",db="$db",project_id="$project_id",guest_id="$guest_id"})
          type: time_series
          legend: CPU

    - name: disk
      description: Disk Monitors
      unit: bytes_per_sec
      queries:
        - query: sum by (device) (rate(libvirt_disk_read_bytes{project_id="$project_id",guest_id="$guest_id"}[$__rate_interval]))
          legend: "read-{{device}}"
        - query: sum by (device) (rate(libvirt_disk_write_bytes{project_id="$project_id",guest_id="$guest_id"}[$__rate_interval]))
          legend: "write-{{device}}"

    - name: project_memory           # no $guest_id: shown for the whole project
      description: Memory by instance
      unit: bytes
      queries:
        - query: 1024 * sum by (guest_name) (libvirt_memory_total{project_id="$project_id"})
          type: pie_chart
          legend: "{{guest_name}}"

- dashboard: physical-infras
  panels:
    - name: load
      description: Load now
      queries:
        - query: max(system_load1{hostname="$hostname"})
          type: gauge
          legend: 1 min
```

### Dashboard keys

| Key | Meaning |
|-----|---------|
| `dashboard` | Required. Entries with the same value make one page |
| `title` | Name shown in the dashboard picker. Defaults to the key |
| `kind` | `instance` (Instance monitors, every user) or `physical` (Physical server monitors, admins only). Defaults to `physical` when the key starts with `physical`, otherwise `instance` |
| `variables` | The dashboard's own variables, used as `$name` in its queries: constants, or query variables picked in a dropdown (`label_values(...)`, see below) |
| `legend_rows` | Default `legend_rows` of the dashboard's panels (4 when not set) |
| `graph_tooltip` | What pointing at a time series chart shows on the page's other charts, like Grafana's *Graph tooltip*: `default` (nothing, each chart on its own), `shared_crosshair` (a line at the same time) or `shared_tooltip` (the line and every chart's values). Users can change it on the page |
| `discover` | Series selector that lists what can be picked (see below) |
| `panels` | The panels, in display order |

When a page has several dashboards of the same kind, a **Dashboard** picker appears above the charts.

### Panel keys

| Key | Meaning |
|-----|---------|
| `name` | Required, unique within the dashboard: letters, digits, `-`, `_`, `.` |
| `title` / `description` | Card title. With both, the description is shown under the title |
| `unit` | `count` (default, also `none`, `short`), `percent`, `percent_unit` (0-1), `bytes`, `bytes_per_sec` (`Bps`), `bits_per_sec` (`bps`), `ops_per_sec` (`iops`), `packets_per_sec` (`pps`), `seconds` (`s`) |
| `type` | Default chart type of the panel's queries |
| `width` | `half` (default) or `full` |
| `min` / `max` | Range of gauges (default 0 to 100 for percentages, otherwise 0 to the largest value) |
| `legend_rows` | Legend rows shown before the legend scrolls (1-50). Default: the dashboard's `legend_rows`, otherwise 4 |
| `max_series` | Most series in the panel's time series chart, the busiest ones (1-50, default 8). Lines past the 8th are dashed, then dotted |
| `queries` | One or more queries |

### Query keys

| Key | Meaning |
|-----|---------|
| `query` | Required. PromQL, with the variables below |
| `type` | `time_series` (default): a line chart over the time range, all time series queries of a panel in one chart. `stat`: the value at the end of the range, as a number. `gauge`: the same as a half-circle gauge. `pie_chart`: one slice per series (the 7 largest and *Other*) |
| `legend` | `auto` (default): the labels that differ between the series, or the panel title when there's one series. Or a template such as `write-{{device}}`: `{{label}}` is replaced by the series' label |
| `unit` | Unit of a `stat`, `gauge` or `pie_chart` query, when it differs from the panel's. A time series chart always uses the panel's unit |

A time series chart shows at most `max_series` series (8 by default), the busiest ones, and says how many
were left out. Use `topk()` in the query to choose which ones yourself.

Legends of time series and pie charts show `legend_rows` rows (4 by default) and scroll for the rest. Users
can tick series in a legend to draw only those; **Show all** shows every series again.

### Variables

Write variables as `$name` or `${name}`. Rassvet escapes their values for a double-quoted PromQL string.

| Variable | Value |
|----------|-------|
| `$project_id` | Instance dashboards: the project of the user's token for project users; for admins the project they picked or the picked instance's project. **Required in every instance query** |
| `$guest_id` | The picked instance (instance dashboards) |
| `$compute_node_id`, `$hostname` | The picked server (physical dashboards) |
| `$region` | The region selected in Rassvet's top bar |
| `$__rate_interval` | Window for `rate()` / `increase()`: the step or `rate_window_seconds`, whichever is larger |
| `$__interval` | The step between two points |
| `$__range` | The length of the time range, e.g. for `avg_over_time(x[$__range])` |

**Your own variables.** Define values you'd otherwise repeat in every query, such as the `monitor` or
`db` label of one Telegraf setup, under the dashboard's `variables`, as a list or a map:

```yaml
- dashboard: cloud.*
  title: Instances
  kind: instance
  variables:
    - monitor: cloud-infras
    - db: public-infras
  panels:
    - name: memory
      queries:
        - query: 'max(libvirt_memory_used_percent{monitor="$monitor",db="$db",project_id="$project_id",guest_id="$guest_id"})'
```

A variable applies to its dashboard only: entries with the same `dashboard` key share them, so they can
be set in one file and used in another. Defining the same variable twice with different values is an
error. `project_id`, `guest_id`, `region` and the `__` names can't be redefined, so `$project_id` always
stays the user's project. A query using a variable that isn't defined is refused when the files are loaded.

**Where a panel appears.** Panels that use `$guest_id` (instance) or `$compute_node_id` / `$hostname`
(physical) are shown when an instance or server is picked. The other panels form the overview: the
project's (instance dashboards) or the whole fleet's (physical dashboards).

### Query variables: `label_values`

A variable whose value is a `label_values(...)` call, as in Grafana, is a **query variable**: Rassvet
lists its values from Prometheus and shows it as a dropdown above the panels. Queries use the picked
value like any other variable.

| Form | Values |
|------|--------|
| `label_values(<selector>, <label>)` | The values of `<label>` on the series matching `<selector>` in the time range |
| `label_values(<label>)` | Every value of `<label>` in the time range (physical dashboards only) |

A query variable's selector can use the variables defined **before** it, so variables can narrow each
other down. For example, to pick compute nodes by availability zone:

```yaml
- dashboard: physical-nova
  title: Compute nodes by zone
  variables:
    - availability_zone: label_values(openstack_compute_node_usage_cpu_allocation_ratio, availability_zone)
    - compute: label_values(openstack_compute_node_usage_cpu_allocation_ratio{availability_zone="$availability_zone"},hostname)
    - compute_node_id: label_values(openstack_compute_node_usage_cpu_allocation_ratio{availability_zone="$availability_zone", hostname="$compute"},compute_node_id)
  panels:
    - name: vcpus
      title: Nova vCPUs
      queries:
        - query: max(openstack_compute_node_usage_vcpus_used{compute_node_id="$compute_node_id"})
          legend: used
        - query: max(openstack_compute_node_usage_vcpus_total{compute_node_id="$compute_node_id"})
          legend: total
    - name: ratio
      title: CPU allocation ratio
      queries:
        - query: max(openstack_compute_node_usage_cpu_allocation_ratio{hostname="$compute"})
          type: stat
```

The page then has three dropdowns, **availability_zone**, **compute** and **compute_node_id**, and the
panels can use `$availability_zone`, `$compute` or `$compute_node_id`. Rassvet resolves the variables in
order, filling each selector with the values picked before it. With `availability_zone` = `az1` and
`compute` = `node1`, the values of `compute_node_id` come from:

```
openstack_compute_node_usage_cpu_allocation_ratio{availability_zone="az1", hostname="node1"}
```

How values are picked:

- The picked values are kept in the page's address as `var-<name>=<value>` (as in Grafana), so a link
  opens the same selection.
- When a picked value isn't among a variable's values (for example after picking another zone), the first
  value is used. A variable without values is empty.
- Changing a variable lists the values of the variables after it again.
- Only one value can be picked per variable; there's no *All* option.

Rules:

- Order matters: write `variables` as a list when they depend on each other. A query variable may use the
  constant variables, `$region`, the query variables before it and, in instance dashboards,
  `$project_id` and `$guest_id` (the instance picked in **Instance**); a variable used before it's defined
  is refused when the files are loaded.
- **Instance dashboards:** the selector must match `project_id=~"$project_id"`. As in `discover`,
  `$project_id` is a regular expression here: the user's project, or for admins the picked project (`.+`
  for all projects). Project users only ever see their own project's values. `label_values(<label>)`
  without a selector isn't allowed.
- **The picked instance:** a variable can read labels of the picked instance, for example its name:

  ```yaml
  variables:
    - guest_name: label_values({project_id="$project_id", guest_id="$guest_id"}, guest_name)
  ```

  Its values are listed again when another instance is picked. While no instance is picked, `$guest_id`
  is empty and such a variable has no values. With an instance picked, `$project_id` is that instance's
  project, so `project_id="$project_id"` works too; without one, admins looking at all projects need
  `project_id=~"$project_id"`.
- **Physical dashboards** may define `compute_node_id` and `hostname` themselves, as in the example.
  The dashboard then has no **Physical server** picker: its variables pick the server, and all its panels
  are shown at once. Without them, the server picker fills `$compute_node_id` and `$hostname`, and query
  variables may use those.
- A query variable lists at most 5000 values.

### What can be picked: `discover`

The instance and server pickers list the label sets of a series selector over the time range
(`/api/v1/series`). Defaults:

```yaml
# instance dashboards
discover: '{project_id=~"$project_id",guest_id!=""}'
# physical dashboards
discover: '{compute_node_id!=""}'
```

Rassvet reads `guest_id`, `guest_name`, `project_id` and `project_name` from instance series, and
`compute_node_id` (or `hostname` when there is none), `hostname` and `region` from server series. In
`discover`, `$project_id` is a regular expression: the user's project, or `.+` for admins, so use
`project_id=~"$project_id"`. Project users only ever get their own project's instances, whatever the
selector returns.

`discover` may use `$project_id`, `$region` and the dashboard's constant variables (not query variables). The default selectors match
every series of every instance. On a large cloud, a single metric is much cheaper, for example:

```yaml
- dashboard: cloud-infras
  variables:
    - db: public-infras
  discover: 'libvirt_memory_total{db="$db",project_id=~"$project_id"}'
```

## Telegraf

The built-in panels expect the labels and metric names below. With your own panel files, only the labels
read from `discover` matter: `guest_id`, `guest_name`, `project_id`, `project_name` for instances, and
`compute_node_id` / `hostname` for servers.

- Instances: the libvirt exec script (`libvirt_*`, `libvirt_disk_*`, `libvirt_net_*`), labelled
  `monitor`, `project_id`, `project_name`, `guest_id`, `guest_name`.
- Physical servers: Telegraf's `cpu`, `mem`, `system`, `disk`, `diskio` and `net` inputs, labelled
  `monitor`, `compute_node_id`, `hostname`.
- Nova's view: the OpenStack database exec script (`openstack_compute_node_usage_*`,
  `openstack_project_usage_total_*`).

On each compute node, run the libvirt script for instance metrics and Telegraf's own inputs for the
server. Tag them with `monitor`, and give the physical inputs the node's `compute_node_id` and `hostname`
(`openstack hypervisor show <host> -c id -c hypervisor_hostname`):

```toml
[global_tags]
  region = "RegionOne"

[[inputs.exec]]
  commands = ["/usr/bin/python3 /opt/telegraf/libvirt_telegraf.py"]
  timeout = "30s"
  data_format = "influx"
  [inputs.exec.tags]
    monitor = "cloud"

[[inputs.cpu]]
  percpu = false
  totalcpu = true
  [inputs.cpu.tags]
    monitor = "physical"
    compute_node_id = "6f2c4d0e-7f1b-4a8e-9b0c-2d3e4f5a6b7c"
    hostname = "compute-1"
# Same tags on [[inputs.mem]], [[inputs.system]], [[inputs.disk]], [[inputs.diskio]] and [[inputs.net]].

[[outputs.prometheus_client]]
  listen = ":9273"
```

Run the OpenStack database script on one controller (`inputs.exec` with `data_format = "influx"`), and have
Prometheus scrape every Telegraf, or send to Prometheus with remote write.

## Connect Rassvet

Add a `[cloud.extensions.monitors]` table under the cloud's `[[cloud]]` block in `rassvet.toml` and restart
Rassvet. Clouds without the table don't show the Monitoring menu.

```toml
[[cloud]]
id = "lab"
# ...

[cloud.extensions.monitors]
prometheus_url = "http://prometheus.example.com:9090"  # any Prometheus-compatible query API
# bearer_token_file = "/etc/rassvet/prometheus.token"   # or bearer_token, or username + password(_file)
# ca_file = "/etc/ssl/certs/prometheus-ca.pem"
project_max_range_days = 60
admin_max_range_days = 365
# timeout_seconds = 30
# rate_window_seconds = 300   # smallest rate() window: at least 4 × the Telegraf interval
monitor_panels_paths = "/etc/rassvet/monitor-panels"   # or a list of files / directories
```

For VictoriaMetrics, use the address of its Prometheus query API: `http://victoriametrics:8428` for a
single node, or `http://vmselect:8481/select/<tenant>/prometheus` for a cluster.

Prometheus is only called by the Rassvet server, so it doesn't have to be reachable from users' browsers.

## Use it

- **Instance monitors** (admin view): pick a **Project** (or *All projects*), then an **Instance**. Without
  an instance you see the dashboard's overview panels for the project.
- **Physical server monitors**: pick a server by host name, or leave it empty for the fleet overview.

Both pages offer presets from the last 5 minutes to the last year, and a custom from / to.
