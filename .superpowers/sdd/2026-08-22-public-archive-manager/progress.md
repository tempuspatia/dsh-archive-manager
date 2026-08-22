# SDD ledger — plan: /Users/majaxstudio/Desktop/AIDev/dsh-archive-manager/.worktrees/public-archive-manager/docs/superpowers/plans/2026-08-22-public-archive-manager.md

## Preflight interface scan

| Tasks / surface | Producer → consumer | Finding |
| --- | --- | --- |
| 1 → 2 / `package.json`, `contracts.js` | Public ESM package and opaque ID validation → archive service request boundaries | Consistent; Task 2 only consumes validated IDs through the host layer. |
| 2 → 3 / `ArchiveService` | `list`, `unarchive`, runtime adapter → lifecycle-safe `delete` and `sweepPending` | Consistent; Task 3 extends the same service rather than adding a second mutation path. |
| 3 → 4 / host action result | `{ succeeded, pending, failed }` and persistence-only artifact access → guarded HTTP routes | Consistent; exports remain read-only and do not consume pending-delete state. |
| 4 → 5 / routes and browser state | Namespaced host paths → settings client actions | Consistent; Task 5 calls only the four Task 4 routes. |
| 5 → 6 / release assets | Clean test/CI/documentation surface → GitHub repository, tag, release | Consistent; publication is last and requires a clean candidate. |
| Task 1 internal | Contract tests, then contract implementation | Consistent. |
| Task 2 internal | Projection tests, then registry-backed restore | Consistent. |
| Task 3 internal | Cold delete, then resident deferral/sweep | Consistent. |
| Task 4 internal | ZIP tests, then route tests | Consistent. |
| Task 5 internal | Pure client state tests, then UI/assets | Consistent. |
| Task 6 internal | Verification, then public repository/release | Consistent. |

Ruling: The plan names illustrative DSH adapter methods that may differ from the rc.8 runtime. Implement a feature-detected adapter around the actual rc.8 registry and persistence service interfaces, while retaining the public behavior and all safety checks. This is required because the specification makes runtime services authoritative; the cost if incorrect is that the plugin will fail to activate on rc.8 and needs a compatibility patch.

Ruling: Export requests are capped at 200 sessions even though general mutations permit up to 500 IDs. Export has an additional 2 GiB artifact cap, so this tighter read-only limit prevents unbounded memory or archive work; the cost if wrong is that a user must export more than 200 sessions in batches.

Ruling: rc.8 has no supported unarchive/delete RPC. The host adapter will update `workspaceRegistry.state.archivedSessionIds` only through `await workspaceRegistry.setState(nextState)`, resolve each artifact from `sessionPersistence.list()` and `locate(header)`, and use feature-detected resident-session disposal before a scoped session-directory removal. This follows the observed rc.8 lifecycle surfaces while keeping the new implementation independent; the cost if those internal surfaces drift is a deferred deletion rather than data loss.

Task 1: fix round 1/5 (security error projection and manifest-validation scope addressed; commits 94b45ed..da25a1b)
Task 1: fix round 2/5 (stale validation workflow references addressed; commits da25a1b..0fbd018)
Task 1: fix round 3/5 (Task 5 manifest staging command addressed; commits 0fbd018..e404f50)
Task 1: complete (commits 6437292..e404f50, review clean)

Ruling: No browser projection may contain a filesystem path. The spec's no-path global constraint overrides the earlier path-search wording; list and search use title, workspace name, workspace ID, and session ID. The cost if wrong is reduced ability to distinguish identically named workspaces, which is preferable to leaking local project layout.

Ruling: Restore cancels a pending deletion before it updates archive membership. If cancellation fails, the registry is not changed; if registry persistence fails after cancellation, the session stays archived but is no longer pending, requiring an explicit future deletion. This asymmetric ordering guarantees an unarchived session is never left scheduled for deletion; the cost if wrong is a safe but stale archive entry rather than data loss.

Ruling: Physical deletion requires a canonical artifact directory proven to be inside the configured session root and to match the expected per-session layout; otherwise deletion is deferred or rejected. The cost if a valid future DSH storage layout changes is that deletion stops safely until the compatibility adapter is updated.

Ruling: Pending-deletion durability is a precondition to any resident-session cancellation, disposal, or filesystem removal. The pending record carries enough phase information to complete registry cleanup if a crash happens after artifact removal. The cost if the pending store is unavailable is a failed delete with the original session untouched.

Ruling: All plugin restore/delete operations use one mutation coordinator and recheck archive membership immediately before physical deletion. DSH has no external unarchive API in rc.8; unsupported direct registry writes cannot be transactionally locked, so a detected restore cancels deletion and the residual micro-window is documented as a runtime limitation. The cost if a third-party mutates registry state in that window is a possible stale error requiring manual recovery, not a supported public flow.

Ruling: Export performs all selection, persistence inspection, and size-cap checks before committing HTTP 200. The stream phase may only fail by terminating an already-started download; all predictable selection/size failures use a typed public JSON error before headers. The cost if an artifact changes after preflight is a failed download rather than an incorrectly successful JSON response.

Ruling: To make preflight and exported bytes identical, export snapshots selected artifacts into an OS-temporary, request-scoped staging area after validation and before HTTP 200. The staging area is removed on normal completion, failure, or client abort; it is not a retained backup. The cost is temporary disk I/O up to the 2 GiB cap in exchange for deterministic export limits and error handling.

Task 2: fix round 1/5 (path-free projection and restore ordering addressed; commits e084669..6841c74)
Task 2: fix round 2/5 (zero-write cancellation-failure proof and plan wording addressed; commits 6841c74..da947db)
Task 2: complete (commits e404f50..da947db, review clean)

Task 3: fix round 1/5 (canonical scope, pre-mutation journal, recovery phase, restore recheck, and flush behavior addressed; commits 65677cf..d41d0fe)
Task 3: fix round 2/5 (pending traversal validation and containment bypass addressed; commits d41d0fe..49d8470)
Task 3: complete (commits da947db..49d8470, review clean)

Task 4: fix round 1/5 (preflight HTTP contract, error typing, bounded export, coverage, and lint/config validation addressed; commits 3622269..f93d913)
Task 4: fix round 2/5 (immutable snapshot, stream cancellation, and per-file lint addressed; commits f93d913..0563599)
Task 4: fix round 3/5 (preflight abort propagation addressed; commits 0563599..3e78573)
Task 4: fix round 4/5 (late snapshot and cancellation-race handling addressed; commits 3e78573..4507bc9)
Task 4: fix round 5/5 (deterministic late-snapshot regression proof addressed; commits 4507bc9..2a05077)
Task 4: complete (commits 49d8470..2a05077, review clean)

Task 5: complete (commits bc9c5f3..92b995a, review initially found cross-task runtime concerns; final client-state and Settings registration tests pass after the compatibility remediation).

Ruling: Backup export must use the persistence backend's exact raw-artifact contract, including the DSH session header, rather than reconstructing logs from an inspected event list. This preserves recoverability; the cost if the raw capability is absent is a safe unsupported-runtime error.

Ruling: Browser export requires the File System Access API and writes the streamed response directly to the user-selected file. There is deliberately no `response.blob()` fallback, so unsupported browsers receive a localized error instead of risking a multi-gigabyte in-memory buffer.

Ruling: A failed request-scoped snapshot cleanup is retried three times, then reported as a safe retryable error with no path disclosure. The staging directory is never treated as a retained user backup.

Task 6: candidate verified (commit 51f4463 plus 70f8982; fresh `npm test` 84/84, lint, manifest/package validation, package dry-run, diff check, and an isolated DSH rc.8 Web mount all passed. The mount returned `GET /plugins/dsh-archive-manager/state` as `{\"sessions\":[]}`.)
