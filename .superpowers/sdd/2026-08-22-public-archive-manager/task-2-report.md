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

- `delete(ids)` and `sweepPending()` remain intentionally unimplemented for Task 3; no deletion, pending-store persistence, routes, exports, or UI work was started here.

## Fix round 1

Commit: `ae33f451cda23549a026f4290e9ddb4f8eb321e1` — `fix: keep archive projection path-free`

### Changes

- `ArchiveService.list()` now emits only `id`, `title`, `createdAt`, `workspaceId`, `workspaceName`, and `archived`; it does not emit a workspace or persistence filesystem path.
- The public design and implementation plan now define client search as title, workspace name, workspace ID, and session ID only.
- Serialized restore now cancels pending deletion before it calls the registry state writer. A failed cancellation leaves archive membership intact. A later registry persistence failure leaves the session archived but no longer pending, which is the required safe stale state.

### TDD RED evidence and verification

- RED: `npm test -- test/archive-service.test.js --test-name-pattern='projects only archived'` failed because the browser projection still included `workspacePath`.
- RED: `npm test -- test/archive-service.test.js --test-name-pattern='pending deletion cancellation|registry persistence fails'` failed because cancellation occurred after registry mutation: cancellation failure removed `a` from the archive, and registry failure retained `a` in pending state.
- GREEN: the focused restore command passed 6 tests; `npm test -- test/archive-service.test.js` passed 6 tests; full `npm test` passed 11 tests.
- `node --check lib/archive-service.js`, `node --check test/helpers/fake-runtime.js`, `node --check test/archive-service.test.js`, `npm run lint`, `npm run validate:manifest`, and `git diff --check` all passed.

## Fix round 2

Commit: `a9823cd8fdc69359030f65267b33aebe15175de3` — `test: prove cancellation avoids registry writes`

### Changes and evidence

- The fake workspace registry now exposes `setStateCalls` and increments it on every attempted `setState` call.
- The pending-cancellation failure test asserts both preserved archive membership and `setStateCalls === 0`, proving no registry write is attempted when cancellation rejects.
- RED: before adding the observable counter, `npm test -- test/archive-service.test.js --test-name-pattern='pending deletion cancellation fails'` failed with `undefined !== 0`.
- GREEN: the same focused command passed 6 tests; `npm test -- test/archive-service.test.js` passed 6 tests; `npm run lint`, `npm run validate:manifest`, `node --check test/helpers/fake-runtime.js`, and `git diff --check` passed.
- The Task 2 plan now specifies the binding restore sequence: validate, cancel pending deletion, then call `setState`; cancellation failure makes zero registry writes, while registry-write failure leaves the session archived but no longer pending.
