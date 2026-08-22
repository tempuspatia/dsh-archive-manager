# Export release-blockers report

Date: 2026-08-22

## Scope

This change is limited to final-release export behavior, its public error
contract, browser save flow, tests, and the README privacy statement. It does
not modify `lib/archive-service.js`, `lib/pending-store.js`, archive membership,
or pending-deletion state. No GitHub operation was performed.

## Verified DSH 0.1.0-rc.8 contract

The implementation was checked against the installed CLI packages under
`/Users/majaxstudio/.hermes/node/lib/node_modules/@deepseek-ai/dsh` before the
export code was changed. The CLI, persistence seam, and JSONL backend all report
version `0.1.0-rc.8`.

The installed persistence declaration defines `SessionRawArtifact` as exactly:

- `meta: SessionHeader`, parsed from the artifact's first line;
- `filename: string`, the backend-owned artifact basename without a physical
  encoding suffix;
- `content: string`, the full backend-owned artifact text decoded from its
  physical encoding.

The seam requires consumers to check `supportsRawArtifacts` before calling
`readRaw(id, signal)`. The installed JSONL backend sets the capability to
`true`; its `readRaw` reads a revision-stable physical artifact, decodes complete
zstd frames when needed, parses and verifies the first-line header, and returns
`{ meta, filename: "session.jsonl", content }`. It does not reconstruct content
from `inspect().events`.

## Changes

### Exact raw artifact export

- Export now requires `supportsRawArtifacts === true` and a callable
  `readRaw`. `inspect` and `locate` are no longer part of the export contract.
- Every selected ID is still checked against current archive membership and the
  persistence header list before its raw artifact is read.
- The returned raw shape, safe basename, metadata ID, and first-line DSH
  `type: "session"` header are validated. The unchanged `content` is staged and
  zipped under `sessions/<opaque-id>/<backend-filename>`.
- The 200-session and 2 GiB aggregate limits, exact selected-ID manifest,
  path-like-ID rejection, immutable staging, bounded ZIP output, and request
  abort propagation remain in place.

### Cleanup observability and retry

- Snapshot deletion is retryable: a failed removal clears the in-flight removal
  latch, and cleanup is attempted up to three times.
- ZIP EOF is not emitted until snapshot cleanup succeeds. A persistent cleanup
  failure destroys the response stream with the safe
  `EXPORT_CLEANUP_FAILED` error instead of completing successfully.
- Preflight and stream-construction failure paths use the same cleanup retries;
  a cleanup failure supersedes the original error so a retained snapshot is
  never silent.
- The host maps a pre-header cleanup failure to a safe HTTP 503 JSON error. It
  also emits a path-free server diagnostic after retries are exhausted, which
  covers client-disconnect cases where no response can be delivered.

### Browser streaming save

- The browser calls `showSaveFilePicker` directly from the export action, opens
  the chosen writable file, performs the existing guarded POST, and pipes
  `response.body` into the writable stream.
- `response.blob()`, object URLs, hidden download links, and full-ZIP browser
  buffering were removed.
- Fetch/body/pipe failures explicitly abort the partially written local file.
  A browser without the File System Access API is rejected before the POST with
  a localized `EXPORT_STREAMING_UNSUPPORTED` message; there is no buffering
  fallback.
- Ordinary state projection remains limited to public metadata. The README now
  states that normal UI use never receives logs and that an explicit export
  streams only the selected backend-owned raw logs into a user-chosen file.

## TDD evidence

The first focused red run was:

```text
npm test -- test/export-zip.test.js test/client-state.test.js
26 tests: 12 passed, 14 failed
```

The intended failures showed that the old exporter rejected the real
`readRaw`-only fixture as `UNSUPPORTED_RUNTIME`, the browser streaming helper
did not exist, and cleanup-failure expectations were unmet. A dedicated header
test also failed before implementation because the old runtime gate ran first.

Localized unsupported-browser and safe pre-header cleanup errors received a
separate red run:

```text
node --test --test-name-pattern='maps public error codes|surfaces a safe retryable cleanup failure' test/client-state.test.js test/host-routes.test.js
2 tests: 0 passed, 2 failed
```

After the minimal implementation, the focused export/client suite passed
27/27, the focused host-route suite passed 15/15, and the complete suite passed
84/84.

## Final validation

All commands completed with exit code 0:

- `npm test` — 84 tests passed, 0 failed/cancelled/skipped.
- `npm run lint` — syntax checks passed for every `lib/*.js` file.
- `npm run validate:manifest` — manifest and Cordis client shape passed.
- `npm run validate:package` — release metadata and required files passed.
- `npm pack --dry-run` — 12 expected package files, 24.8 kB packed / 88.9 kB
  unpacked; no test, report, or private file entered the package.
- `git diff --check` — no whitespace errors.

## Residual considerations

- File System Access API support is intentionally required for export. Browsers
  without it receive the explicit localized unsupported message and cannot use
  a memory-buffering fallback.
- If the host cannot remove a snapshot after three attempts, the export fails
  visibly and logs a safe diagnostic, but an operator may still need to correct
  the temporary-directory filesystem condition before a later retry can clean
  retained data.
