# Task 4: Bounded exports and guarded host routes

## Scope completed

- Added `lib/export-zip.js`, using `fflate` to stream a ZIP directly to the response. It emits a minimal manifest plus only selected `sessions/<opaque-id>/session.jsonl` artifacts, never writes a retained backup, limits selection to 200 IDs, and stops if exported artifact bytes exceed 2 GiB.
- Added exact host routes at `/plugins/dsh-archive-manager/{state,unarchive,export,delete}`. State applies a path/content-free projection; all POST routes require the exact `x-dsh-archive-manager: 1` guard, a JSON object no larger than 64 KiB, opaque bounded IDs, and fresh archive-membership validation before dispatch.
- Added late rc.8 host registration: `webServer` then `httpServer`, `workspaceRegistry` then `workspace`, and `sessionPersistence` are all required. Registration is routed through `ctx.effect` when provided. The host only activates when `managedSessionRoot` and `dataDirectory` are explicit configuration values; it does not derive a destructive root from a home directory.
- Added safe public error mapping for stale archive selection and the export-size limit, without returning a path, log, or exception detail.

## TDD evidence

RED runs observed before their implementations:

```text
$ npm test -- test/export-zip.test.js
ERR_MODULE_NOT_FOUND: lib/export-zip.js

$ npm test -- test/host-routes.test.js
ERR_MODULE_NOT_FOUND: lib/index.js

$ npm test -- test/host-routes.test.js --test-name-pattern='waits for all host services'
Expected values to be strictly equal: 0 !== 4

$ npm test -- test/contracts.test.js --test-name-pattern='export size failure'
Expected EXPORT_TOO_LARGE; received INTERNAL_ERROR
```

GREEN and final verification:

```text
$ npm test -- test/contracts.test.js test/export-zip.test.js test/host-routes.test.js
# tests 9
# pass 9

$ npm test
# tests 31
# pass 31

$ npm run lint
> node --check lib/contracts.js

$ node --check lib/index.js
$ node --check lib/export-zip.js
$ git diff --check
```

## Commit

- `feat: add export and guarded host routes`

## Concerns

- The host intentionally remains dormant without explicit `managedSessionRoot` and `dataDirectory` configuration. The public configuration documentation is Task 5 scope, so this task does not add UI or release documentation.
- The running DSH Web profile was inspected for rc.8 service names and registration conventions, but it was not assembled and exercised end-to-end here. The route/lifecycle tests use an isolated rc.8-shaped host fake.

## Fix round 1: preflight and bounded streaming

- Export is now asynchronous at the host boundary: it rechecks archive membership, requires a current persistence header and location, inspects every selected artifact, and aggregates the exact artifact bytes before the route calls `writeHead(200)`. Stale records return `SESSION_NOT_ARCHIVED`; unavailable inspection/location returns `EXPORT_UNAVAILABLE`; oversize requests return `EXPORT_TOO_LARGE` with no ZIP response headers.
- ZIP output is fed in 64 KiB artifact chunks into a Readable bridge with a 1 MiB producer queue plus Node's high-water mark. When a consumer stops reading, artifact production awaits available queue space rather than accumulating an unbounded output queue. Preflight counting discards each inspection and event serialization is per-event, avoiding a second whole-session JSONL aggregation.
- All POST boundaries now have coverage for guard failure, 64 KiB JSON-body cap, opaque IDs, the 200-ID export cap, stale selection, stale persistence records, inspection/location errors, and the exact 2 GiB cap boundary. Host activation additionally requires nonempty absolute configured paths for both the managed root and plugin data directory. `npm run lint` now syntax-checks every current `lib/*.js` module.

### Fix-round TDD evidence

RED, before implementation:

```text
$ npm test -- test/export-zip.test.js test/host-routes.test.js
SyntaxError: export-zip.js does not provide addExportBytes
SESSION_NOT_ARCHIVED was returned as INTERNAL_ERROR
oversize export returned 500 instead of 413
relative/empty storage configuration reached pending-store construction
```

GREEN and final verification:

```text
$ npm test -- test/export-zip.test.js test/host-routes.test.js
# tests 14
# pass 14

$ npm test
# tests 41
# pass 41

$ npm run lint
> node --check lib/*.js

$ node --check lib/index.js
$ node --check lib/export-zip.js
$ git diff --check
```
