# Use cases

Eight use cases covering every asset type — image, video, audio, sensor, document and other. Each carries numbered requirements (`R-nn`) that the acceptance tests cite.
The actor is the **collection agent** unless stated; the **coordinator** is the lab person who
handles corrections and deletion requests (often the same person). Screens are described in
[app-design.md](app-design.md); file rules in [data-contract.md](data-contract.md).

| ID | Use case | Screen |
|---|---|---|
| UC-01 | Open a collection folder | Start |
| UC-02 | Load the consented list | Start |
| UC-03 | Tag the people in an asset | Tagging workspace |
| UC-04 | Record bystanders, or nobody | Tagging workspace |
| UC-05 | Resume a collection | Start |
| UC-06 | Review and save the metadata sheet | Review |
| UC-07 | Correct held assets | Corrections |
| UC-08 | Process a deletion request | Corrections |

---

### UC-01 · Open a collection folder

1. The agent clicks **Open collection folder** and picks the folder.
2. The app lists every asset in it and its subfolders, reads each asset's capture time, and
   starts hashing in the background.
3. The agent confirms or edits the collection name (default: the folder name).

| # | Requirement |
|---|---|
| R-01 | Every file in the folder and its subfolders is an asset, except hidden files and the app's own files; each gets an `asset_type` from its extension (app-design.md §3.1), extendable per collection with `dct-types.json`. |
| R-02 | Each asset's `asset_id` is its path relative to the folder with `/` separators. |
| R-03 | Capture time is EXIF `DateTimeOriginal` for assets (interpreted in the collection's capture time zone, R-48, stored in UTC), the `mvhd` creation time for MP4/MOV, and otherwise the file's last-modified time, marked as such. |
| R-04 | Each asset's SHA-256 is computed from its bytes, streamed in chunks; hashing runs in the background and shows progress; a 1 000-file folder and a 4 GB video both stay responsive. |
| R-05 | In a browser without the File System Access API the app shows one page explaining that Chrome or Edge is required, and nothing else. |
| R-06 | No file byte, filename or hash is sent over the network. The page's CSP has `connect-src 'none'`. |
| R-38 | The app never modifies, converts, re-encodes or writes into an asset file; the only files it writes are the sheet, the progress file and its backup and, when it is damaged, a kept-aside copy (R-44) (and deletes, on request, under UC-07 and UC-08). |

### UC-02 · Load the consented list

1. The agent picks the list file.
2. The app checks it (L01–L04) and shows project, people, how many are not selectable, and
   `list_valid_until`.

| # | Requirement |
|---|---|
| R-07 | A list failing L01–L04 is refused whole, with the reason. |
| R-08 | The list is held in memory only; it is never written to browser storage, the progress file, the URL or logs. |
| R-09 | When resuming, a list for a different project than the progress file's is refused. |
| R-43 | A list generated before the newest list already used for the collection (recorded in the progress file, or loaded earlier in the session) is refused whole with the reason; a list already loaded stays in use. |
| R-44 | Before each progress write, the current progress file is copied to `.dct-progress.bak.json` if it is valid. A damaged progress file is never overwritten silently: tagging waits until the agent restores the backup, rebuilds from the saved sheets (R-45) or starts fresh, and the damaged file is first kept as `.dct-progress.damaged-<UTC timestamp>.json`. |
| R-45 | When the progress file is damaged, or missing while `asset_export_*.csv` sheets are in the folder, the app offers to rebuild the tags from those sheets: applied oldest first by `exported_at`, a later sheet replacing an asset's earlier rows; sheets it cannot read, or for another project, are listed and not used. |
| R-46 | When **Save sheet** is pressed, every file going into the sheet is checked on disk again: a file whose size or modified time changed is hashed again. A file whose SHA-256 no longer matches the one its tags were made against is flagged *changed — check tags*, a file that is gone is flagged *missing*, and the sheet is not written. A file only touched (same bytes) passes. |
| R-47 | Only one tab tags a folder at a time. On opening a folder, the app asks its other open tabs (BroadcastChannel, directory handle compared with `isSameEntry`; no personal data sent) and, if one has the folder open, holds tagging until the agent chooses to continue in this tab. Before each progress write, the app checks that `.dct-progress.json` is still what it last read or wrote; if another window or program changed it, auto-save stops for the session with a banner, and nothing is overwritten. |
| R-48 | The time zone EXIF capture times are read in is chosen per collection on the Start screen (default `VITE_CAPTURE_TIMEZONE`, else `Asia/Kolkata`) and kept in the progress file (`capture_timezone`); opening the folder again uses it. Changing it re-reads the images' EXIF times; times from MP4/MOV headers and file dates do not change. |
| R-49 | A sensor recording takes one person (its wearer) and no bystanders: once one person is selected the others cannot be, and the bystander stepper is not offered. A sensor that already has more (from older progress, or a withdrawn wearer counted as a bystander under R-42) shows a warning; extra people and bystanders can be taken away, never added. |
| R-50 | **Undo** (button and Ctrl+Z / Cmd+Z outside text fields) takes back the last tagging change — selecting or removing a person, the bystander count, *No person*, the outside-review confirmation, a reset of ineligible tags, an applied bulk change — one at a time, up to 50. It is cleared when a save holds assets, an asset is redacted, deleted or found changed on disk, or another folder is opened; an asset since held, deleted or missing is never changed by Undo. |
| R-51 | The open asset's tags can be added to several assets at once (**Select several**, then pick assets in the list), and **Copy tags from previous** (`c`) adds the previous asset's tags to the open one. Copying only adds — people not yet tagged, and the bystander count when higher — and never removes a person or lowers a count. Each person is checked against the target's capture time like a manual selection; sensors keep one wearer and get no bystanders; *No person* is copied only onto untagged assets; deleted and missing assets are skipped. The result is reported in counts, and one Undo takes the whole copy back. |
| R-52 | While some assets are not done, **Save done assets only (N)** saves a batch sheet with every row of each done, active asset: the same `collection_ref`, a new `export_id`, validated like any sheet and checked on disk (R-46). Held assets in it are recorded as for any save. **Save sheet** still needs every asset done. A later sheet carrying an asset replaces its earlier rows (data contract §2); see open-questions.md Q-01. |
| R-42 | A tag the loaded list no longer allows is flagged with its reason: the person is not on a newer list for the same project (for example they withdrew consent), is now marked a minor, or their consent had expired at the asset's capture time. Its asset is not done, and the flag says how many assets are affected. After the agent confirms, per asset or for all affected assets at once, each such tag is removed and counted as one bystander, so the asset is held (or becomes *bystander only*). A flagged tag cannot be removed any other way. |

### UC-03 · Tag the people in an asset

1. The agent opens an asset; it shows large, with zoom.
2. The agent searches the list by name or contact hint and selects each person who appears.
3. The app records the person on the asset and saves progress.

| # | Requirement |
|---|---|
| R-10 | Rows with `is_minor = true` show the reason and have no Select action. |
| R-11 | Rows whose consent had expired at the asset's capture time show the date and have no Select action. |
| R-12 | When the asset was captured after `list_valid_until`, no row is selectable and the app asks for a newer list. |
| R-13 | No screen lets a user type or edit `project_id`, `person_id` or `consent_id`. |
| R-14 | A person can be selected once per asset; selecting again does nothing. |
| R-15 | A person not on the list cannot be added; they can only be counted as a bystander. |
| R-16 | Selected people can be removed until the sheet is saved. |
| R-17 | The workspace is fully usable by keyboard: next/previous asset, play/pause, search, select, no person, add bystander. |
| R-39 | Each type has a viewer (asset, video, audio, sensor text, PDF); a file the browser cannot show falls back to type, size and capture time, with "view this file in your usual viewer, then tag it here". |
| R-40 | The people panel states what "appears" means for the type (visible, visible or heard, heard, wore the device, named in the document). |

### UC-04 · Record bystanders, or nobody

| # | Requirement |
|---|---|
| R-18 | **Others in this asset** records a bystander count from 0 to 20. |
| R-19 | **No person in this asset** cannot be turned on while people are selected or bystanders counted, and disables both while on. |
| R-20 | An asset is done when it has at least one selected person, or "No person" on. An asset with bystanders and no selected person is never done and shows "bystander only — delete this file". |
| R-21 | The asset list shows each asset's type and state and a done count; it can filter by state and by type. |
| R-41 | A video or audio asset is done only after it has been played to the end in the app, or the agent confirms they reviewed it outside the app; the confirmation is recorded in the progress file. |

### UC-05 · Resume a collection

1. The agent opens a folder that already has a progress file.
2. The app offers **Resume**, restores every tag, and asks for the consented list.

| # | Requirement |
|---|---|
| R-22 | Progress is saved to `.dct-progress.json` in the folder within one second of every change; it holds identifiers only (app-design.md §4). |
| R-23 | On resume, assets missing from the folder are shown as *missing*, new assets as *untagged*, and assets whose hash changed since the last save as *changed — check tags*. |
| R-24 | A crash or reload loses at most the last second of tagging. |

### UC-06 · Review and save the metadata sheet

1. The agent opens **Review**. The app validates the whole collection.
2. With no errors and every asset done, the agent clicks **Save sheet**.

| # | Requirement |
|---|---|
| R-25 | Review runs the TypeScript validator over the exact rows the sheet would contain. |
| R-26 | Each error is listed against its asset with the validator's code and message, and links back to that asset. |
| R-27 | **Save sheet** is disabled while any error exists or any asset is not done. |
| R-28 | Assets held for bystanders are listed before saving. |
| R-29 | The sheet is written into the folder per the data contract, with a new `export_id`; the app shows the file name. A download copy is offered as well. |
| R-30 | The review screen warns when an asset path contains a name from the list. |

### UC-07 · Correct held assets

**Actor** Coordinator. **Trigger** A saved sheet had assets with bystanders.

| # | Requirement |
|---|---|
| R-31 | **I redacted it** re-hashes the file; an unchanged hash is refused; a changed hash clears the bystander count and keeps the selected people. |
| R-32 | **I deleted it** marks the asset `deleted` once the file is gone, or deletes it after confirmation. |
| R-33 | **Save correction sheet** writes only the corrected assets, with the same `collection_ref` and a new `export_id`, and it validates. |
| R-34 | A bystander count can be cleared only through R-31 or R-32. |

### UC-08 · Process a deletion request

**Actor** Coordinator. **Trigger** We send a list of `asset_id`s to delete — for example after a
person withdrew consent.

| # | Requirement |
|---|---|
| R-35 | The coordinator loads or pastes the `asset_id`s; the app shows which it found in the folder and which it did not. |
| R-36 | One confirmation deletes all found files from the folder; each becomes a `deleted` row in a correction sheet. |
| R-37 | The Start screen reminds the coordinator to delete the consented list file for any project whose last sheet is more than 7 days old. |
