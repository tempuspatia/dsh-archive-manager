# Task 1 report

## Changed files

- `package.json`: Node >=22 package scaffold, host/client entry declarations, and test/lint/package-validation scripts.
- `cordis.yml`: host and client Cordis registrations.
- `lib/contracts.js`: session ID validation/deduplication, mutation-guard validation, public error projection, and the package error class.
- `test/contracts.test.js`: contract tests for IDs, mutation guard, and stack-free public errors.

## Commits

- `9ed47ff65f2b3e668f4eb1e863a4296f186097a8` — `chore: scaffold public archive manager`

## Tests and output summary

- `node --test test/contracts.test.js` (RED before implementation): failed with `ERR_MODULE_NOT_FOUND` for `lib/contracts.js`, as expected.
- `npm test -- test/contracts.test.js`: PASS, 3 tests.
- `npm run lint`: PASS (`node --check`).
- `npm run validate:package`: PASS.

## TDD RED evidence

The contract test was written before `lib/contracts.js` existed. Running it produced a TAP failure caused by the missing module (`ERR_MODULE_NOT_FOUND`), then the minimal implementation was added and the same test passed.

## Concerns

- `lib/index.js` and `lib/client.js` are declared package entry points but are intentionally deferred to later tasks.
- The mutation guard currently expects the exact value `1`; callers should send the package-defined guard rather than a truthy substitute.

## Fix round 1

Commit: `50f2b48ebb9509fb69361de83dc1cbec15f6e152` — `fix: sanitize public archive errors`

### Changes

- `lib/contracts.js`: `toPublicError` now recognizes only approved `ArchiveManagerError` codes and maps them to fixed safe messages; all unknown errors become a generic `INTERNAL_ERROR` response.
- `test/contracts.test.js`: added a regression test proving absolute paths and content markers from unknown errors are not returned, and verified known error messages are fixed.
- `package.json`: renamed `validate:package` to `validate:manifest` to make clear that the script validates metadata and does not require later-task entrypoint files to exist.

### TDD evidence and verification

- RED: the updated confidentiality tests failed before the fix because `toPublicError` returned both the caller-provided known-code message and the unknown error's path/content-bearing message.
- GREEN: `npm test -- test/contracts.test.js` passed all 4 tests; `npm run lint` passed; `npm run validate:manifest` passed.

## Fix round 2

Updated `docs/superpowers/plans/2026-08-22-public-archive-manager.md` so Task 1 runs `npm run validate:manifest`, while Task 5 adds the release-only `validate:package` check after both declared entrypoints exist; Task 5 and Task 6 retain full-release validation.

Verification: `npm run validate:manifest` and `npm run lint` both passed after the plan update. No production files were changed in this round.

## Fix round 3

Updated the Task 5 release-assets `git add` command to include `package.json`, ensuring the release-only `validate:package` script is committed with the release assets.

Verification: `git diff --check` passed; no production files were changed.
