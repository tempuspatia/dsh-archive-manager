# rc.8 compatibility remediation report

Date: 2026-08-22

## Status

Complete. The archive manager now follows the installed DSH `0.1.0-rc.8`
persistence and bundle contracts without requiring manual storage configuration.

## Backend evidence used

- The installed JSONL persistence backend exposes an absolute `root` property.
- `locate(meta)` returns a project-scoped artifact path shaped as
  `<root>/<project-key>/<encoded-session-id>/session.jsonl` or
  `session.jsonl.zstd`.
- Project keys are `_no-cwd` or are derived from `meta.cwd`; session ids use the
  backend's path-segment encoding.

## Changes

- Replaced the duplicate host/client Cordis rows with one bundle `insert` for
  `dsh-archive-manager`; browser loading remains declared by `dsh.client`.
- Defaulted the managed session root from `sessionPersistence.root` and the
  private pending store to `$DSH_HOME/plugin-data/dsh-archive-manager` (falling
  back to `~/.dsh`). Explicit invalid paths still prevent route registration.
- Restricted deletion to the exact rc.8 artifact names and directory depth,
  exact project key derived from the located header, encoded session id, and a
  realpath-contained managed root.
- Added pending schema version 3 with the validated relative session directory.
  Version 1 and 2 records remain readable and migrate on the next safe write.
- Revalidated private pending directories structurally, against the session id,
  against the managed root, and through the deepest existing realpath ancestor
  before post-removal recovery.

## TDD evidence

The new tests were first observed failing against the pre-remediation code:

- rc.8 zstd deletion and restart sweep remained pending.
- a valid-looking wrong project sibling was deleted.
- traversal and symlink pending recovery incorrectly cleared archive membership.
- omitted host configuration registered no routes.
- the Cordis patch exposed two loader rows.
- pending records remained schema version 2 and stored no recovery directory.

After the focused implementation, the targeted compatibility suite passed 42
tests, followed by the complete suite.

## Verification

- `npm test`: 66 passed, 0 failed.
- `npm run lint`: passed.
- `npm run validate:manifest`: passed.
- `npm run validate:package`: passed.
- `npm pack --dry-run --json`: passed; 12 package entries, no bundled packages.
- Isolated rc.8 install: `dsh plugin --profile web add <local-package>` passed.
- Isolated rc.8 composition: `dsh --profile web --dump-config` contained exactly
  one `dsh-archive-manager` host row.
- `git diff --check`: passed.

## Concern

A legacy version 2 record already in a post-removal phase has no project-scoped
directory to prove. If its persistence header is also gone, recovery deliberately
leaves it pending instead of guessing from the opaque id. New version 3 records
carry the validated relative directory and recover normally.

## Post-review fix round

- Mirrored rc.8 home expansion for literal `~`, `~/`, and `~\` values before
  resolving `$DSH_HOME`.
- Added a regression that changes cwd between two plugin mounts while using a
  literal `~/...` home and proves both pending writes reach one home-relative
  `plugin-data/dsh-archive-manager` store. It failed against the old resolver
  because each cwd received a different literal-tilde directory, then passed
  after the fix.
- Replaced the export snapshot cleanup helper's final filesystem probe with a
  one-second condition wait that returns immediately on `ENOENT` and throws an
  explicit timeout if cleanup is never observed.

Post-review verification:

- `node --test test/host-routes.test.js`: 14 passed, 0 failed, run twice.
- Backend/package suite excluding concurrent Task 5 client tests: 61 passed,
  0 failed.
- `npm run lint`, `npm run validate:manifest`, and
  `npm run validate:package`: passed.
- `npm pack --dry-run --json`: passed; 12 package entries, no bundled packages.
- Scoped `git diff --check`: passed.
- A complete-suite run was attempted and reached 68 passes plus three failures
  in concurrently added Task 5 client tests whose helper exports had not landed
  yet. Those UI files were not modified in this remediation; the combined suite
  is to be rerun after the Task 5 commit.
