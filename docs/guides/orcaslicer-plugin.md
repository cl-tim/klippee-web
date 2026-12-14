# Klippee for OrcaSlicer

Edit your presets in OrcaSlicer and use Klippee for backup and recovery.
Install [Klippee 1.7.2](https://klippee.xyz/install/klippee_orca.py) through
the Plugins manager in OrcaSlicer 2.5.3.

## Connect once

1. In the Klippee website, open **Orca Workspace** and choose **Connect
   OrcaSlicer**, then **Copy code**.
2. In OrcaSlicer, open the **Klippee** tab, paste the code under **Connect
   OrcaSlicer**, then choose **Connect**. Approve Orca’s permission prompts.
3. Back on the Klippee website, turn on **Allow backups** under **Connected
   Orca installations** for the new connection.

## Back up from OrcaSlicer

In Orca, open **Klippee → Back up to Klippee**, then **Confirm backup**.
Repeat after you save changes in Orca. Klippee shows the time of the last backup.
Each library backup replaces the previous library backup.

**Other options → Save current setup** records the active selection and its
unsaved edits as a separate snapshot.

### Back up with a one-use code

1. In Klippee’s **Orca Workspace**, open **Plugin installation and help**,
   choose **Get a one-use backup code**, then copy it.
2. In Orca’s Klippee tab, open **Other options → Use a one-use code**. Paste
   the code and choose **Review upload**.
3. Choose **Confirm backup** after reviewing the profiles and destination.

The backup includes user presets and enabled printer profiles across all nozzle
variants. System ancestors and the current setup are retained for reference.
Klippee omits the generated bundle copies from older plugin restores from the
backup's profile list. Older backups may still show these with a **Restored**
label.

Profiles also display nozzle size, printer model, filament material and process
layer-height tags from the saved settings. Process and filament nozzle tags use
their explicit printer compatibility lists. The **Nozzle size** filter applies
across all three profile tabs; unrestricted profiles remain available for any
size. Missing printer references and compatibility expressions are marked for
review rather than treated as unrestricted. Search also matches these tags.
Existing imports gain tags from their stored preset settings when reloaded.

Each import replaces the account's latest library snapshot atomically; it does
not merge conflicting names from different installations. Optional printer links
and immutable saved setups are retained. Renaming a profile creates a different
profile identity; old links are not guessed onto the new name. The workspace
shows the latest import time, not a live connection. **Reload library** reloads
Klippee's stored data; it does not read Orca. Import again to capture changes.

**Export library backup** downloads every imported profile, ancestor and the
captured current setup. Open the backup in the plugin to review a library restore.

## Save the current setup

Expand **Saved setups**, choose **Save current setup from OrcaSlicer**, then use
that code in the plugin. Review the selected printer profile, process, ordered
filament slots and unsaved edits, name the setup and choose **Save to Klippee**.
Existing saved setups remain available across physical printer changes. Deleting
a physical printer removes its optional links, not the library or saved setups.

Codes expire after ten minutes. They authorize one import or one setup save,
not account access or downloading. Repeating a request is idempotent; replaying
an older successful import cannot overwrite a newer import. Requests are limited
to 8 MB and 768 ancestry nodes for libraries, 512 KB for individual setups.
Library nodes are stored separately to stay within D1 row limits. Imports use a
single transactional batch, so failures cannot leave a partially replaced library.

When you enable the plugin, OrcaSlicer asks for any missing permissions to
contact `https://klippee.xyz` and run background threads. Capture runs on
Orca's UI thread and HTTP runs in a background thread. Orca may also ask
for permission to access preset files.
Changes to profiles or the current setup after review require a fresh review.
Connection/account fields are excluded; custom G-code is included. No models or
printer actions are sent.

When you first connect to a self-hosted site, Orca asks separately for
network access to that site. On OrcaSlicer 2.5.3 the grant covers that
host's paths and ports. Klippee sends requests only to the original site and
port from the code, using direct connections with redirects disabled. Orca may
ask again after a plugin update. Review or revoke site access under
**Plugins → Klippee → Permissions**.

## Restore local presets

1. In Orca’s Klippee tab, open **Restore presets → Review latest backup**.
   To recover one preset, expand **Restore one preset** and choose **Review
   selected profile**. For an existing JSON export, use **Restore from a
   Klippee file**.
2. Review the list of replacements and creations. Klippee matches user presets
   by type and name. Built-in, subscribed and bundle presets appear outside the
   restore. Save or discard any unsaved edits to presets being replaced.
3. Choose **Restore local presets**. Klippee writes to Orca's user preset files
   and stores the previous versions in the rollback folder shown in Orca.
4. Restart OrcaSlicer before editing or backing up again. Choose **Check last
   restore** to compare the loaded settings with the backup.

Library recovery uses saved preset settings. Restoring a specific saved setup
can also apply its captured unsaved edits. A setup with different edits for two
slots sharing one filament preset needs individual review in Orca. The restore
does not change the project or configure its selected printer, process or slots.

Klippee keeps inheritance links that Orca can resolve when it loads the
files. If a parent is unavailable at load time, the review shows that its
captured settings will be written directly into the preset. Missing user
parents can also be recreated. Review custom G-code in backups from other
people before printing.

### Roll back a restore

The rollback folder is in Klippee's plugin storage, outside Orca's preset
menus. Each numbered JSON is the previous version of a replaced file.
`manifest.json` lists the target profile folder, relative output paths and
the corresponding backup file. Close Orca before copying a previous version
back over a replaced preset. Entries whose backup is null were created by
the restore. After checking for later edits, you can remove those files
to reverse the creation. If a restore was interrupted, **Check last restore**
identifies its rollback folder. After rolling back an interrupted restore,
move `local-restore.json` out of the plugin storage folder to clear the
interrupted restore receipt.

## Responsiveness, page reload and unload

Backup validation runs off the UI thread. After confirmation, the plugin locks the preset files, saves their previous versions, and writes the reviewed changes.

The page requests authoritative Python state on load, recovering its review,
edited title, restore selections and busy/progress state without echoing the
connection code. A reloaded page resumes polling unfinished operations.

Cancel or unload stops new work, cancels socket I/O without joining a blocked
reader, closes staged restore work and clears connection codes and reviews.
Cancelled workers retain no native handles and their eventual results are
discarded, including after re-enabling the plugin. On Windows an in-flight
socket read can finish at its timeout despite socket shutdown; DNS follows the
OS resolver's deadline. Neither is waited on by the UI. A save already accepted
by Klippee can still complete. Reload the library or saved setups before retrying it.

This follows Orca's [Pages](https://www.orcaslicer.com/wiki/developer_reference/plugin_development/api_reference/pages),
[Host](https://www.orcaslicer.com/wiki/developer_reference/plugin_development/api_reference/host)
and [permission](https://github.com/OrcaSlicer/OrcaSlicer/blob/v2.5.2/docs/HLSD/plugin-permissions.md)
contracts without changing Orca itself.

Version 1.6.0 remembers a read-only library connection across Orca restarts.
It does not sync automatically or connect to the physical printer. Klippee lists
paired installations and their last library request; that is not a live status.

## Authorization and privacy

Connection codes authorize one new setup for one account-owned printer. They
cannot list/download setups, edit existing assets, publish content, or operate
the printer. Cancelling a code revokes it. Codes contain an HTTPS service origin
and a random bearer value in the URL fragment; the bearer is sent only in an
Authorization header, never an API URL. The server stores only its keyed hash.
HTTP is permitted only for loopback development. Redirects are rejected.

The plugin keeps upload codes and captures in memory, not Orca settings or project
files. A successful save clears them. Explicit Cancel
clears the reviewed capture and code from plugin memory; use **Cancel code** in
Klippee to revoke server authorization as well.

Known printer connection and account credential fields are excluded in both
the plugin and server. The review shows excluded field names. This is not a
general secret scanner: custom G-code and unknown setting values are included,
so inspect custom macros for personal information before saving. Setups remain
private and have no publishing route.

Retries with the same code return the first successful setup rather than
creating duplicates. Removing a saved setup also revokes its original code.
Expired/cancelled codes require a new code. Each account can retain 20 saved
setups (maximum 512 KB per capture) and five unexpired connection codes. Remove
an old setup or cancel/wait for an old code when reaching these limits.

## Profile and library export formats

**Export profile for OrcaSlicer** downloads the saved settings and ancestry of
one library profile. **Export library backup** downloads the entire library
including its saved presets and the current setup. Plugin 1.7.0 accepts both
exports in addition to saved setup JSON files.

The profile download is an authenticated, account-owned GET at
`/api/orca/library/profile-export?profileId=...`. It uses
`klippee-orca-profile/v1` inside the `snapshot` wrapper. Connected installs
download the same data via bearer-authenticated POST routes, with the library
revision pinned during review.

## Remembered library connections (1.5.0)

The connection code expires after ten minutes. The plugin exchanges it for a
remembered device credential. Opening the plugin after a restart checks that
connection and reads the saved library. After an offline error, use
**Restore presets → Refresh backups** to retry.

The backend stores only a keyed hash in `orca_devices` (migration 0026) and limits
each account to ten installations. New connections authorize library listing,
individual profile downloads, library recovery and disconnecting themselves. Version 1.6 adds an
owner-controlled upload permission; read-only connections cannot upload. Device
credentials cannot read saved setups, manage other devices or operate a printer. Pairing is
idempotent for the same client-generated secret and rejects a second secret.
Cancelling the pairing code also revokes a device paired through it.

The device secret is kept in `library-connection.json` in SDK-owned plugin
storage, never in page messages, presets, projects or restore receipts. On POSIX
the file is created with mode 0600; Windows inherits the user's application-data
permissions. It is a bearer credential, not an encrypted vault: anyone who can
read that account's plugin storage can access its library, and upload if enabled,
until revocation. Do not
share or publish plugin storage backups. Disabling/unloading the plugin clears
memory while retaining this file for the next launch.

**Other options → Disconnect OrcaSlicer** removes the local credential and revokes it at Klippee.
If offline or a permission is denied, local removal still succeeds; revoke the
installation under **Connected Orca installations** in the web workspace when
online. Web revocation takes effect on the next request. A rejected credential
is forgotten locally. Pair again to reconnect. Existing profiles and models are
never removed by disconnecting.


## Import profiles and save setups using the connection (1.6.0)

Plugin updates reuse the remembered connection. **Allow backups** is a
per-installation permission for library backups and setup snapshots. Each
upload starts with a review in OrcaSlicer. A setup needs a name. Changed
settings require another review. Use **Reload library** in the web workspace
to see an upload made through the saved connection.

`POST /api/orca/device/upload-connection` authenticates the saved device credential
and requires its upload permission. It authorizes one ten-minute operation with
its own client-generated ID and secret, retained only in plugin memory. The
existing import/save endpoints keep their validation, size/storage limits and
retry receipts. A retry creates at most one snapshot/import; a fresh review gets
a new ID. The long-lived device credential is never accepted directly as an
upload grant. No account/printer ID can be supplied to change ownership.

Migration 0027 adds `uploads_enabled` (default false) and ties temporary operation
grants to their device. Turning uploads off deletes all of that installation's
pending grants in the same transaction. Disconnecting also removes them, while
saved profiles and setups remain. The server checks permission for each use;
revocation between review and confirmation prevents the upload. Library writes
remain atomic and optional physical-printer links survive imports.

## Share profiles in Shared Configs

In **Orca Workspace**, expand a printer, filament or process profile and choose
**Publish to Shared Configs**. Give the listing a readable name and description,
review the exact saved profile and its ancestors, and confirm public access. The listing
keeps the derived nozzle, material, layer-height and printer-model tags. Supporting
restore presets are included as ancestors, rather than offered as separate listings.

Connection credentials are removed again before publication. Detected credentials
in custom G-code block publishing; other findings require acknowledgement. Review
all G-code and identifying details yourself as well. Captured unsaved edits, other
library profiles, printer links and saved setups are excluded. If the imported
library changes during review, open a fresh review before publishing.

Published profiles appear under
[**Shared Configs → Orca profiles**](https://klippee.xyz/shared-configs?type=orca),
with search, profile type and nozzle filters. Their `/assets/...` links work
without signing in. Download
the JSON and open it under **Restore from Klippee** in plugin 1.3.0 or later. The
native snapshot includes ancestry and unknown settings for recovery in Orca.
Review compatibility names and custom G-code for the destination printer.

Enable **Automatically update after Orca re-imports** to update an existing listing
from the latest imported saved profile and future imports. Otherwise, imports stay
private until you choose **Review and republish**. Automatic updates retain the
public name, description and URL, update derived tags, and keep full ancestry.
Repeated identical imports do not create new public versions. Unsaved edits and
new, unpublished profiles remain private. A renamed or missing profile is not
matched by guesswork; its last public version remains available with a review
message. Findings pause changed profiles for manual review. Disabling updates or
removing a listing prevents later imports from publishing it automatically.

Choose **Related printer config** to link a profile to one of your published
printer configurations. The profile page links to the configuration that supplies
its macros, and the configuration page lists its related Orca profiles and nozzle
tags. This is an owner-declared relationship, not an automatic compatibility test.
Changing the link or automatic-update setting saves immediately for a published
profile without creating another profile version. Configurations removed from
Shared Configs are unlinked automatically.

Republish updates the existing link even if its public name changes.
**Remove from Shared Configs** withdraws the listing without deleting the private
profile. Publication is limited
to 64 public profiles per account and 480 KB per profile including its ancestors;
private export remains available for larger profiles.

The browser-only review, publish and removal endpoints use
`/api/orca/library/publication`; `PATCH` manages publication settings. Native
connections cannot change those settings. An authorized import updates only
listings that their owner has already opted into automatic updates.
Public snapshots use the existing `public_companion_assets` store. The anonymous
`GET /api/public-companion-assets` catalog returns summaries, with `q`, `kind`,
`nozzle` and `offset` filters and 24 results per page. Migration 0029 stores native
profile identities, automatic-update status and the public printer-config link.
`GET /api/public-packages/:slug/orca-profiles` returns the reciprocal public links.
