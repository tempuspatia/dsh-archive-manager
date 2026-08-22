# DSH Archive Manager — Public Release Design

## Goal

Publish `tempuspatia/dsh-archive-manager`, an independently maintained MIT-licensed DeepSeek Harness (DSH) Web plugin. It provides a local settings page for discovering archived sessions, searching them, restoring them, exporting backups, and permanently deleting individual, selected, or all archived sessions.

## Scope and compatibility

- First supported runtime: DSH `0.1.0-rc.8` Web profile on Node 22.
- Distribution: a public GitHub repository; users install from GitHub with `dsh plugin --profile web add github:tempuspatia/dsh-archive-manager`.
- The plugin does not patch DSH core, publish session data, or remove workspace/project directories.
- Importing backups, npm publication, cloud synchronization, and non-Web DSH profiles are out of scope for v0.1.0.

## Architecture

### Browser client

The client registers an additive `settings.section` named **Archived Sessions / 已归档会话**. It provides a workspace-grouped, searchable list, selection controls, action feedback, and accessible confirmation dialogs. English and Simplified Chinese labels are included.

The browser never reads DSH storage directly and never receives conversation messages, tool output, credentials, or raw log files. It calls only package-namespaced host endpoints and refreshes its list after a successful action.

### Host service

The host feature-detects the DSH Web server, workspace registry, session persistence, and session lifecycle services before registering its routes. Its namespaced loopback endpoints provide:

| Endpoint | Purpose |
| --- | --- |
| `GET /plugins/dsh-archive-manager/state` | Return a minimal archived-session projection. |
| `POST /plugins/dsh-archive-manager/unarchive` | Restore one or more archived sessions. |
| `POST /plugins/dsh-archive-manager/export` | Stream a ZIP containing selected session backups and a manifest. |
| `POST /plugins/dsh-archive-manager/delete` | Permanently delete one or more archived sessions. |

The registry remains the source of truth for archive membership. The host resolves every artifact through DSH's persistence service; it never accepts a filesystem path from the browser and never writes `workspace.json` directly.

## Safety model

- Every mutating request requires a package-specific request header, JSON schema validation, an archive-membership check, and a bounded list of non-empty session IDs.
- Delete requires an explicit confirmation dialog. Single, selected, and all deletion requests state the exact count and irreversibility.
- Before deleting a loaded session, the host requests DSH's normal disposal lifecycle, waits for the session to quiesce and persistence to retire, then removes the resolved session artifact. If that lifecycle cannot be confirmed, it records a local pending deletion and completes it safely during the next DSH boot.
- A pending delete remains archived and hidden; unarchiving it cancels the pending deletion. A crash during deletion leaves an entry for the boot-time sweep rather than silently producing a partial result.
- Export is read-only. ZIP files contain only the selected session artifacts and a metadata manifest; they are streamed to the browser and not retained by the plugin.
- Plugin-only metadata, pending deletions, and audit-safe error information reside under `$DSH_HOME/plugin-data/dsh-archive-manager/`.

## User flows

1. The user opens **Settings → Archived Sessions** and can search title, workspace name, workspace ID, or session ID.
2. **Restore** removes archive membership and returns the session to the normal sidebar without changing its persisted log.
3. **Export selected** downloads a ZIP backup without changing archive status.
4. **Delete** opens a confirmation dialog. On confirmation, the host deletes safely and reports succeeded, pending, and failed IDs. The client refreshes the list and sidebar.
5. **Delete all** uses the same guarded bulk path; an empty archive set does nothing.

## Testing and release quality

- Unit tests cover record projection, search, workspace grouping, request validation, export manifest selection, restore, single/bulk/all deletion, registry failure, filesystem failure, and pending-delete recovery.
- Host tests use an isolated temporary DSH home and mocked DSH runtime services. They never read or mutate a real DSH session.
- Client tests cover action state, disabled pending actions, count-aware confirmation, and bilingual labels.
- GitHub Actions runs install, tests, package-contract validation, and lint on Node 22 for every push and pull request.
- The README contains English and Chinese installation, usage, upgrade, uninstall, compatibility, privacy, and irreversible-delete guidance. The repository includes `LICENSE` (MIT), `CONTRIBUTING.md`, and a security policy.

## Repository and release plan

The repository is created as public at `https://github.com/tempuspatia/dsh-archive-manager`. The initial release commits the plugin, documentation, tests, and CI, then tags `v0.1.0` after a local DSH `rc.8` smoke test. GitHub is the sole distribution channel in this release.
