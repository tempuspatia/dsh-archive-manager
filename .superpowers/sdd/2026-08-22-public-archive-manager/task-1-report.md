# Task 1 report

## Changed files

- `package.json`: Node >=22 package scaffold, host/client entry declarations, and test/lint/package-validation scripts.
- `cordis.yml`: host and client Cordis registrations.
- `lib/contracts.js`: session ID validation/deduplication, mutation-guard validation, public error projection, and the package error class.
- `test/contracts.test.js`: contract tests for IDs, mutation guard, and stack-free public errors.

## Commits

- `609fe9ffb277abd4c7c499ac85bb68895e5f1ff8` — `chore: scaffold public archive manager`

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
