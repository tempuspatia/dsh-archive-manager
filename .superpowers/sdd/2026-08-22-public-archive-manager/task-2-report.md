# Task 2 report

## Changed files

- `lib/archive-service.js`: archived-session projection via registry and persistence metadata, plus serialized registry-backed unarchive.
- `test/helpers/fake-runtime.js`: isolated registry, persistence, workspace, and pending-store fakes.
- `test/archive-service.test.js`: projection, stale-ID, selection, and all-or-nothing restore tests.

## Compatibility and safety

- The archive set is read from `workspaceRegistry.state.archivedSessionIds` (with the documented `workspace` compatibility alias).
- Restore copies registry state and writes it only through `await workspaceRegistry.setState(nextState)`; it never assigns registry fields directly.
- Projection consumes `sessionPersistence.list()` metadata (with the test/runtime `persistence` alias) and registry workspace metadata only. It does not inspect session content or resolve artifact paths.
- A stale archived ID remains manageable as an `Unavailable session` record. Every selected restore ID must still be archived before any registry mutation occurs.

## TDD RED evidence

- `npm test -- test/archive-service.test.js --test-name-pattern='projects only archived'` failed with `ERR_MODULE_NOT_FOUND` for `lib/archive-service.js` before the service existed.
- `npm test -- test/archive-service.test.js --test-name-pattern='unarchives only'` failed with `TypeError: ...unarchive is not a function` before restore was implemented.
- `npm test -- test/archive-service.test.js --test-name-pattern='stale archived ID'` failed because the missing header projected `title: null` rather than `Unavailable session`.
- `npm test -- test/archive-service.test.js --test-name-pattern='does not mutate the registry'` failed with `Missing expected rejection.` before membership validation was implemented.

## Verification

- `npm test -- test/archive-service.test.js`: PASS, 4 tests.
- `npm test`: PASS, 9 tests.
- `node --check lib/archive-service.js`: PASS.
- `node --check test/helpers/fake-runtime.js`: PASS.
- `node --check test/archive-service.test.js`: PASS.
- `git diff --check`: PASS.

## Commit

- `c48f49ed45aa8a7454f2f2f63f582bd6b47d6520` — `feat: list and restore archived sessions`

## Concerns

- The listed `workspacePath` is the task-required workspace registry metadata field; no persistence artifact path or session content is exposed.
- `delete(ids)` and `sweepPending()` remain intentionally unimplemented for Task 3; no deletion, pending-store persistence, routes, exports, or UI work was started here.
