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

## Fix round 3: preflight cancellation

- The export route now installs request-abort and response-close listeners before it awaits snapshot staging. It passes an `AbortSignal` into the export factory, checks already-aborted/closed request and response state before header commitment, and destroys an already-constructed stream if an earlier abort wins the race.
- Snapshot preflight races registry, persistence listing, location, and inspection awaits against that signal; staging checks it before opening and writing each artifact chunk. Cancellation removes the request-scoped temporary directory and returns without emitting headers or JSON to a disconnected caller.

### Fix-round TDD evidence

RED:

```text
$ npm test -- test/host-routes.test.js --test-name-pattern='aborts pending preflight'
not ok: preflight did not cancel
```

GREEN and final verification:

```text
$ npm test -- test/host-routes.test.js --test-name-pattern='aborts pending preflight'
# pass 9

$ npm test
# tests 47
# pass 47

$ npm run lint
> for file in lib/*.js; do node --check "$file" || exit $?; done

$ node --check lib/export-zip.js
$ node --check lib/index.js
$ git diff --check
```

## Fix round 2: immutable snapshot and cancellation cleanup

- Awaited export preflight now writes every selected, validated persistence inspection into a per-request `mkdtemp()` directory under the operating-system temporary directory. It enforces the 2 GiB cap while staging the exact bytes, then the ZIP reads only those staged artifacts; it never performs a second persistence inspection after HTTP 200 is committed.
- Snapshot directories are removed on preflight failure, producer completion, ZIP error, source-stream cancellation, request abort, and response close. They are request-scoped transient staging, not a retained backup, and their paths are never placed in host JSON.
- The bounded Readable now treats `close` as cancellation, wakes queued producer waiters, and terminates the ZIP source. The route propagates `aborted` and `close` signals to the stream with an idempotence guard.
- Lint runs `node --check` separately for every current `lib/*.js` module. A CI-style test proves Node check fails for a later nonexistent module rather than being silently skipped.

### Fix-round TDD evidence

RED, before snapshot implementation:

```text
$ npm test -- test/export-zip.test.js
second inspection raised EXPORT_UNAVAILABLE after export creation
no snapshot callback/path existed for preflight cleanup assertions
cancelling a stalled producer left its settlement promise pending
```

The route-abort regression was then RED with two `destroy()` calls from one request/response abort sequence; an idempotence guard reduced it to one cancellation.

GREEN and final verification:

```text
$ npm test -- test/export-zip.test.js test/lint.test.js
# tests 11
# pass 11

$ npm test
# tests 46
# pass 46

$ npm run lint
> for file in lib/*.js; do node --check "$file" || exit $?; done

$ node --check lib/export-zip.js
$ node --check lib/index.js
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

## Fix round 4: close preflight filesystem cancellation races

- Snapshot cleanup now records a cleanup request even when `mkdtemp()` has not resolved. If cancellation wins that race, the late-created request directory removes itself before its detached creation operation settles, preventing retained staging data.
- Staged artifact writes now race each pending filesystem write against the request abort signal. On cancellation, preflight schedules the file handle to close when its pending operation finishes but does not retain the snapshot directory or wait for that stalled operation before settling.
- Export routes now stop before invoking export preflight when the request is already aborted or the response is already closed, destroyed, or ended. Response close during an active preflight remains wired to the same abort signal and emits no headers.
- Deterministic regressions cover request-aborted-before-preflight, response-closed/destroyed-before-preflight, response close during preflight, abort during a staged write, and delayed snapshot creation after cancellation.

### Fix-round-4 TDD evidence

RED, with tests added before implementation:

```text
$ npm test -- test/export-zip.test.js test/host-routes.test.js
not ok 11 - cancelling delayed snapshot creation removes the directory created after cancellation
error: snapshot creation did not start
not ok 12 - aborting while a snapshot write is pending settles preflight and removes staging
error: snapshot write did not start
not ok 19 - does not start export preflight when the request is already aborted
Expected values to be strictly equal: 1 !== 0
not ok 20 - does not start export preflight when the response is already closed or destroyed
Expected values to be strictly equal: 1 !== 0
# tests 24
# pass 20
# fail 4
```

The controlled response-close-during-preflight regression passed in the RED run, confirming and preserving the listener behavior introduced in fix round 3.

The staged-write double was then tightened to mirror `FileHandle.close()` waiting for an in-flight write. That exposed and fixed a second cancellation wait:

```text
$ npm test -- test/export-zip.test.js --test-name-pattern='aborting while a snapshot write'
not ok 12 - aborting while a snapshot write is pending settles preflight and removes staging
error: cancelled snapshot write did not settle
# tests 12
# pass 11
# fail 1

$ npm test -- test/export-zip.test.js
# tests 12
# pass 12
# fail 0
```

GREEN and final verification:

```text
$ npm test -- test/export-zip.test.js test/host-routes.test.js
# tests 24
# pass 24
# fail 0

$ npm test
# tests 52
# pass 52
# fail 0

$ npm run lint
> for file in lib/*.js; do node --check "$file" || exit $?; done

$ git diff --check
```

## Fix round 5: prove late snapshot creation before cleanup

- Strengthened only the delayed-snapshot cancellation regression; production code is unchanged.
- The controlled `mkdtemp()` now signals when it starts, waits until cancellation has settled, creates the late directory, signals creation completion, and waits on a separate return gate. The test verifies the directory exists before allowing `mkdtemp()` to return.
- Cleanup has its own completion signal, followed by a direct `ENOENT` assertion. This removes the timing-only `setImmediate` step and avoids a false positive in the older retry helper when the path remained present.

### Fix-round-5 mutation and verification evidence

With the production late-cleanup branch temporarily removed, then restored unchanged after the run:

```text
$ node --test --test-name-pattern="cancelling delayed snapshot creation" test/export-zip.test.js
not ok 1 - cancelling delayed snapshot creation removes the directory created after cancellation
error: late snapshot directory was not cleaned
# tests 1
# pass 0
# fail 1
```

GREEN and final verification:

```text
$ npm test -- test/export-zip.test.js
# tests 12
# pass 12
# fail 0

$ npm test
# tests 52
# pass 52
# fail 0

$ npm run lint
> for file in lib/*.js; do node --check "$file" || exit $?; done

$ git diff --check
```
