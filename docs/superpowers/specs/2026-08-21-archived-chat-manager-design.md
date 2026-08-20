# DSH Archived Chat Manager — Design

## Goal

Create a private DeepSeek Harness (DSH) Web-profile plugin that lets this Mac's user find archived sessions, restore them, or permanently delete them without touching project files or workspace directories.

## Context and constraint

The installed DSH Web profile exposes archival state to the client, but its supported host API offers only `archiveSession`. It has no unarchive or session-delete operation. The plugin therefore needs a host component that owns the storage mutation and a client component that calls that host component over package-private RPC.

The plugin targets the local DSH Web profile only. It is not published and does not alter DSH's installed packages.

## User experience

The plugin adds an **Archived Chats** page in Settings.

- It lists every archived session, grouped by workspace/project path, with ungrouped sessions in their own group.
- Each row shows the persisted session title when available, project path, session ID, and archive state.
- A literal search filters title, project path, and session ID.
- **Restore** returns the session to the normal DSH sidebar and preserves its existing workspace position.
- **Delete** opens a modal showing the title, project path, and full session ID. The user confirms with one explicit **Delete permanently** button; typing a name or ID is not required.
- Deletion removes only the selected session's persisted log and registry references. It never removes a source project, workspace directory, or another session.

## Architecture

### Host package

The host half is injected after the existing DSH storage, workspace, and session-persistence services. It exposes three package-private RPC methods:

| Method | Result | Mutation |
| --- | --- | --- |
| `archived.list` | Minimal archived-session records | None |
| `archived.restore` | Updated archive list | Removes one session ID from the archive set |
| `archived.delete` | Updated archive list | Removes one archived session's log and all references to that session |

The host validates each target before mutating: it must be in the current archive set and resolve to one session artifact under the configured DSH session root. Unknown, active, or malformed IDs fail without writing.

Storage writes are serialized. Registry references are updated before a deletion is finalized, and a failed file removal is surfaced as an error rather than reported as deletion. The host returns only JSON-safe metadata to the browser; it never sends session messages, tool output, credentials, or file contents.

### Client package

The client half registers an additive `settings.section` entry. It uses only the package's private RPC methods and React's supported DSH client slot API.

It owns fetch, search, loading, empty, error, confirmation-modal, and action-pending state. While a restore or delete is pending, the affected row's action buttons are disabled. After a successful mutation it refreshes the list from the host, avoiding optimistic state drift.

## Data and safety rules

- The DSH archive registry remains the source of truth for membership.
- The existing DSH session store remains the source of truth for session metadata and paths.
- Restore removes only archival membership; it preserves session logs and workspace accounting.
- Delete is allowed only for archived sessions and is irreversible once the host completes it.
- A failed confirmation, stale row, repeated action, or storage error must leave unrelated records untouched.
- The plugin uses the active Web profile's configured storage roots, never hard-coded user-home paths.

## Testing

Tests are written before implementation and cover:

1. listing archived records with workspace grouping and metadata projection;
2. literal matching across title, workspace path, and session ID;
3. restoring an archived session and retaining its persisted log/workspace position;
4. rejecting restore/delete for a non-archived or unknown session;
5. deletion removing only the chosen archived session's log and registry references;
6. a failed delete leaving the archive registry and other session artifacts intact;
7. the client confirmation modal preventing deletion until its explicit confirmation button is pressed.

The full test suite, type check, package build, and a DSH profile composition check must pass before installation. A manual local Web-profile check will verify the Settings page can list, restore, and delete a disposable test session.

## Delivery and installation

The source project lives at `/Users/majaxstudio/Desktop/AIDev/dsh-archive-manager`. After verification, it is installed into only the existing `web` DSH profile, then the DSH Web/desktop process is restarted. No DSH core files are patched.
