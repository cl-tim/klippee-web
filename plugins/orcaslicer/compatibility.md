# OrcaSlicer 2.5 plugin compatibility

OrcaSlicer's current stable release as of 26 November 2026 is **2.5.2**
(`f92a7c0`, released 21 November). The published plugin developer wiki is
useful for packaging and registration. Its registry and audit-hook pages
still describe older permission behavior. Use the design document and
implementation from the release tag for permission semantics.
[2.5.2 release](https://github.com/OrcaSlicer/OrcaSlicer/releases/tag/v2.5.2),
[developer wiki](https://github.com/OrcaSlicer/OrcaSlicer/wiki/plugin_development),
[wiki registry](https://github.com/OrcaSlicer/OrcaSlicer/wiki/registry#permissions),
[2.5.2 permissions design](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/plugin-permissions.md).

## Networking and background work

| Host | Registration API | Python worker auditing |
| --- | --- | --- |
| 2.5.0-alpha | The permission declaration accepts `fs_read` only. | Audit context is confined to the Pages callback. Klippee uses an explicit exact-URL audit there to prompt for network consent. |
| 2.5.0-rc and 2.5.2 | `threading=True` declares thread creation. `network=[...]` declares host-scoped network grants during discovery. Orca asks for declared permissions before creating capability instances. | Orca's threading shim propagates the plugin's audit identity into workers. A missing persistable grant posts a prompt and fails the worker's current operation. Approval allows a subsequent attempt. |

[Alpha declaration](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.0-alpha/src/slic3r/plugin/PythonPluginBridge.cpp#L559),
[alpha audit wiki](https://github.com/OrcaSlicer/OrcaSlicer/wiki/plugin_audit_hook),
[RC threading shim](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.0-rc/src/slic3r/plugin/PythonPluginBridge.cpp#L679),
[2.5.2 declaration](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/PythonPluginBridge.cpp#L564),
[2.5.2 runtime prompts](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/PluginAuditManager.cpp#L1730).

The distinction that matters for Klippee's cancellable HTTP transport is
the scope of each grant. Approving a full API URL at runtime persists that
exact target. Orca covers nested audit events while an approved standard-library
operation runs, but plugin callbacks interrupt that coverage. Klippee's
custom HTTP and HTTPS connection classes cross that boundary. A canonical
lowercase `scheme://host` grant covers both the request URL and the
host-targeted network events. It covers all paths and ports for the named
host. The HTTP URL matcher requires the approved scheme.
[2.5.2 network matching](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/PluginAuditManager.cpp#L290),
[operation-root design](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/plugin-permissions.md#decision-order),
[HTTP transport](klippee_plugin.py).

An exact URL can cover the standard `urllib` HTTP and HTTPS handlers through
the operation-root rule. CPython raises `urllib.Request` inside
`OpenerDirector.open` immediately before dispatching to those handlers.
Klippee's custom handlers also attach a separate socket descriptor so closing
the page or cancelling a job can interrupt active I/O. A canonical host
grant authorizes the audited connection events outside the `urllib`
operation root with the same approval.
[CPython opener](https://github.com/python/cpython/blob/v3.12.13/Lib/urllib/request.py#L455),
[2.5.2 operation-root checks](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/PluginAuditManager.cpp#L2070).

`orca.request_permissions` is limited to plugin discovery. In Klippee 1.6.1
the Pages callback requests approval for the host from the connection code
before starting the worker. Orca persists runtime approval targets verbatim,
so the callback emits `urllib.Request` with the canonical `scheme://host`.
The target retains IPv6 brackets and drops the port. The actual request uses
the original origin, including its port, and endpoint. Orca prompts for
thread creation when the plugin first starts a worker. On 2.5.2 users can
also add the server URL through the plugin's Permissions tab to grant
network access to the host.
[2.5.2 runtime approval](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/plugin-permissions.md#runtime-prompts),
[2.5.2 Pages dispatch](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/host/PluginPages.cpp#L128),
[RC dialog](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.0-rc/src/slic3r/plugin/PluginAuditManager.cpp#L1319),
[2.5.2 Permissions tab](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/plugin-permissions.md#persistence-and-editing).

## Packaging, Pages, and presets

The 2.5.2 loader accepts a local single-file `.py` plugin with PEP 723
metadata. The `@orca.plugin` package registration and the Pages capability
still provide the interfaces Klippee uses to render its embedded HTML and
exchange JSON objects. The preset and storage bindings used by Klippee's
capture and restore are present in the 2.5.2 tag, including saved and edited
preset access, ordered filament selections, `reload_local`, and
`orca.host.plugin.storage()`.
[Single-file loader](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/PluginLoader.cpp#L688),
[Pages bindings](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/pluginTypes/pages/PagesPluginCapability.cpp#L30),
[preset bindings](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/host/PluginHostPresets.cpp#L797),
[local bundle reload](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/host/PluginHostPresets.cpp#L640),
[plugin storage](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/src/slic3r/plugin/host/PluginHost.cpp#L15).

The preset editor changes an existing target through the Script worker.
It leaves saving to Orca's preset workflow. Klippee 1.7.0 restores named
user presets by writing their files after confirmation. Orca loads them on
restart because `reload_local` addresses local bundle groups.
[Preset API design](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/preset-plugin-api.md).

## Verification scope

On Windows 2.5.2 (`f92a7c06`), the plugin completed two POSTs to different
endpoints on the same loopback server after native approval for the host and
worker thread. The HTTP and HTTPS fixtures each started with no grants. The
HTTPS fixture trusted a test CA. Declining the native network prompt produced
a permission error before either endpoint received a request.

A synthetic preset round trip compared 754 selected-preset settings and
1,508 ancestor settings, verified two unsaved
edits, and preserved the live selection. The preset fixture uses its own
empty Orca Cloud token store to keep the machine's saved login from selecting
a different preset directory. Alpha's exact-URL path is covered by a unit test.
