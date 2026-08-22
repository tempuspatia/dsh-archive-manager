# Archive-state release blockers report

Date: 2026-08-22

## Scope

This change is limited to final-release archive-state behavior in
`ArchiveService` and its service fixtures/tests. It does not change the export
implementation, browser client, or public documentation.

## rc.8 source characterization

The installed `@deepseek-ai/dsh` and relevant service packages are
`0.1.0-rc.8`. The implementation was checked against their installed runtime
sources before tests were written:

- `SessionHeader` has no title field; the persisted title is the last
  `session/title` event, whose payload contains `title`, `messageSeqs`, and
  `source`.
- `sessionPersistence.inspect(id)` returns `{ meta, events }`.
- workspace records expose `detachSession(sessionId)` as their durable update
  path; the global archive set is updated through `workspaceRegistry.setState`.
- rc.8 keeps workspace header indexes in `headers`, `sessionPaths`, and
  `invalidSessionPaths` maps.
- rc.8 JSONL persistence retains coordinator state/preparations, while the
  projection cache retains per-session records through its domain table.

No storage JSON file is written directly.

## Changes

- Archived rows now derive a human title from the last valid persisted
  `session/title` event when no usable header title exists. Inspection failures
  fall back to `Unavailable session`, and event payloads and paths are never
  projected publicly.
- Pending deletions are excluded from `list()`. A stale unarchive request keeps
  the existing safe behavior: cancel the pending marker before removing archive
  membership.
- After physical removal, deletion detaches every workspace accounting slot,
  invalidates the observed persistence coordinator caches, deletes the
  projection-cache row, purges registry header/path indexes, then removes archive
  membership and the pending marker. Missing or failing observed cleanup
  capabilities keep the deletion pending instead of reporting false success.
- Service tests explicitly cover one selected deletion, mixed selected-bulk
  outcomes, and deleting the complete archive selection. Public outcomes are
  asserted not to contain artifact paths.

## TDD evidence

The initial focused run failed in the intended three places:

- rc.8 title projected as `Unavailable session` instead of the latest title.
- a pending deletion remained visible.
- the deleted ID remained in workspace accounting and runtime caches.

After the minimal implementation, the focused archive-service suite passed
28/28 tests.

## Verification

- Focused archive-service tests: 28 passed, 0 failed/cancelled.
- Full package tests: 84 passed, 0 failed/cancelled.
- `npm run lint`: passed.
- `npm run validate:manifest`: passed.
- `npm run validate:package`: passed.
- `npm pack --dry-run --json`: passed with the expected 12 package files.
- `git diff --check`: passed.

## Compatibility concern

rc.8 does not publish one end-to-end deletion API, so runtime cache cleanup
uses feature-detected fields and update paths observed in the installed rc.8
services. An incompatible future cache shape is deliberately left pending
instead of being reported as a completed deletion.
