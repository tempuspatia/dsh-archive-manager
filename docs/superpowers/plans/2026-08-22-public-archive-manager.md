# DSH Public Archive Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and publish a public DSH `rc.8` Web plugin that lists, searches, restores, exports, and safely deletes archived sessions.

**Architecture:** A Node host plugin owns DSH runtime calls and namespaced loopback routes. A browser plugin adds one Settings page and renders only host-projected metadata. The registry and persistence service remain authoritative; plugin data holds only a pending-deletion queue.

**Tech Stack:** Node.js 22 ESM, `node:test`, `fflate`, DSH `0.1.0-rc.8`, Cordis host/client plugins, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-08-22-public-archive-manager-design.md`

## Global Constraints

- Support the DSH `0.1.0-rc.8` Web profile in v0.1.0 without patching DSH core.
- Never return messages, tool output, credentials, raw paths, or raw session logs to the browser.
- Never accept filesystem paths or edit `workspace.json` directly.
- Guard every mutation with `x-dsh-archive-manager: 1`, JSON validation, archived-membership validation, and a 500-ID maximum.
- Delete only archived sessions; use DSH lifecycle disposal for resident sessions and defer deletion if safe disposal cannot be verified.
- Store durable pending-deletion records (opaque ID plus deletion phase only) at `$DSH_HOME/plugin-data/dsh-archive-manager/pending-deletions.json`.
- Export only selected artifacts into a streamed ZIP; do not retain a backup on disk.
- Include English and Simplified Chinese UI and README text, an MIT license, Node 22 CI, and public GitHub distribution.

---

## File Structure

- `package.json`: public ESM metadata, DSH entrypoints, dependencies, scripts.
- `cordis.yml`: Cordis host and browser registrations.
- `lib/contracts.js`: request validation and public error mapping.
- `lib/archive-service.js`: list, restore, delete, and boot-time sweep adapter.
- `lib/pending-store.js`: atomic pending-deletion persistence.
- `lib/export-zip.js`: bounded manifest and ZIP streaming.
- `lib/index.js`: Web-server route binding.
- `lib/client.js`: Settings section, UI state, confirmation dialog, translation tables.
- `test/helpers/fake-runtime.js`: isolated registry, persistence, lifecycle, and router fixtures.
- `test/*.test.js`: contracts, service, export, route, and browser-state behavior.
- `.github/workflows/ci.yml`: Node 22 verification.
- `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`: public documentation.

### Task 1: Scaffold the package and validate untrusted input

**Files:**
- Create: `package.json`, `cordis.yml`, `lib/contracts.js`, `test/contracts.test.js`

**Interfaces:**
- `requireSessionIds(value, { maximum = 500 })` returns unique opaque session IDs.
- `requireGuard(headers)` accepts only the package mutation guard.
- `toPublicError(error)` returns `{ code, message }` without a stack trace.

- [ ] **Step 1: Write failing tests.**

~~~js
test('accepts unique opaque IDs and rejects a path-like ID', () => {
  assert.deepEqual(requireSessionIds(['a', 'a', 'b']), ['a', 'b'])
  assert.throws(() => requireSessionIds(['../x']), { code: 'INVALID_SESSION_IDS' })
})

test('requires the archive-manager mutation guard', () => {
  assert.throws(() => requireGuard({}), { code: 'MUTATION_GUARD_REQUIRED' })
  assert.doesNotThrow(() => requireGuard({ 'x-dsh-archive-manager': '1' }))
})
~~~

- [ ] **Step 2: Verify RED.**

Run: `npm test -- test/contracts.test.js`
Expected: FAIL because `lib/contracts.js` is missing.

- [ ] **Step 3: Implement the smallest contract module and package manifest.**

~~~js
export function requireSessionIds(value, { maximum = 500 } = {}) {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum) throw new ArchiveManagerError('INVALID_SESSION_IDS', 'Select between 1 and 500 archived sessions.')
  const ids = [...new Set(value)]
  if (ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id))) throw new ArchiveManagerError('INVALID_SESSION_IDS', 'Each session ID must be an opaque identifier.')
  return ids
}
~~~

Declare Node `>=22`, `lib/index.js` as host entry, `lib/client.js` as client entry, and scripts `test`, `lint`, and `validate:manifest`. The manifest check validates package metadata and Cordis registration without requiring later-task entrypoint files.

- [ ] **Step 4: Verify GREEN and commit.**

Run: `npm test -- test/contracts.test.js && npm run validate:manifest`
Expected: PASS.

~~~bash
git add package.json cordis.yml lib/contracts.js test/contracts.test.js
git commit -m "chore: scaffold public archive manager"
~~~

### Task 2: Project archived sessions and restore them safely

**Files:**
- Create: `lib/archive-service.js`, `test/helpers/fake-runtime.js`, `test/archive-service.test.js`

**Interfaces:**
- `new ArchiveService(runtime, pendingStore)` exposes `list()`, `unarchive(ids)`, `delete(ids)`, and `sweepPending()`.
- `list()` returns only `{ id, title, createdAt, workspaceId, workspaceName, archived: true }` records.

- [ ] **Step 1: Write a failing projection test.**

~~~js
test('projects only archived sessions with workspace metadata', async () => {
  const service = new ArchiveService(fakeRuntime({ archived: ['a'], sessions: [{ id: 'a', title: 'Old work' }, { id: 'b', title: 'Visible work' }] }), memoryPendingStore())
  assert.deepEqual((await service.list()).sessions.map((row) => row.id), ['a'])
})
~~~

- [ ] **Step 2: Verify RED.**

Run: `npm test -- test/archive-service.test.js --test-name-pattern='projects only archived'`
Expected: FAIL with missing `ArchiveService`.

- [ ] **Step 3: Implement minimal projection through registry and persistence services.**

~~~js
async list() {
  const ids = [...this.registry.archivedSessionIds]
  return { sessions: await Promise.all(ids.map((id) => this.#projectArchived(id))) }
}
~~~

`#projectArchived` uses persistence metadata and emits `Unavailable session` for stale archived IDs; it never opens arbitrary paths.

- [ ] **Step 4: Verify GREEN.**

Run: `npm test -- test/archive-service.test.js --test-name-pattern='projects only archived'`
Expected: PASS.

- [ ] **Step 5: Write a failing restore test.**

~~~js
test('unarchives only selected IDs and cancels their pending deletion', async () => {
  const pending = memoryPendingStore(['a'])
  const runtime = fakeRuntime({ archived: ['a', 'b'] })
  await new ArchiveService(runtime, pending).unarchive(['a'])
  assert.deepEqual([...runtime.workspaceRegistry.archivedSessionIds], ['b'])
  assert.deepEqual(await pending.list(), [])
})
~~~

- [ ] **Step 6: Verify RED, implement, and verify GREEN.**

Run RED: `npm test -- test/archive-service.test.js --test-name-pattern='unarchives only'`
Expected: FAIL because `unarchive` is missing.

Implement `unarchive(ids)` as a serialized call to the registry adapter. Validate every ID before mutation, then cancel pending deletion with `await pendingStore.removeMany(ids)` before `await registry.setState(nextState)`. If cancellation fails, make zero registry writes and leave archive membership unchanged. If the registry write fails after cancellation, leave the session archived but no longer pending as the safe stale state.

Run GREEN: `npm test -- test/archive-service.test.js`
Expected: PASS.

- [ ] **Step 7: Commit.**

~~~bash
git add lib/archive-service.js test/helpers/fake-runtime.js test/archive-service.test.js
git commit -m "feat: list and restore archived sessions"
~~~

### Task 3: Delete through the DSH lifecycle and recover deferred work

**Files:**
- Create: `lib/pending-store.js`
- Modify: `lib/archive-service.js`, `test/archive-service.test.js`

**Interfaces:**
- `createPendingStore({ dataDirectory })` has `list()`, `listRecords()`, `addMany(ids)`, `setPhaseMany(ids, phase)`, and `removeMany(ids)` with atomic JSON replacement.
- `delete(ids)` returns `{ succeeded, pending, failed }`, with `failed` entries shaped as `{ id, code, message }`.

- [ ] **Step 1: Write the failing cold-session delete test.**

~~~js
test('deletes only the selected cold archived artifact through persistence', async () => {
  const runtime = fakeRuntime({ archived: ['a', 'b'], cold: ['a'] })
  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a'])
  assert.deepEqual(result, { succeeded: ['a'], pending: [], failed: [] })
  assert.equal(runtime.persistence.deletedIds.includes('a'), true)
  assert.equal(runtime.persistence.deletedIds.includes('b'), false)
})
~~~

- [ ] **Step 2: Verify RED, implement, and verify GREEN.**

Run RED: `npm test -- test/archive-service.test.js --test-name-pattern='deletes only the selected cold'`
Expected: FAIL because `delete` is missing.

Implement `#deleteOne(id)` to validate archive membership, resolve the artifact only through persistence, dispose resident sessions with cause `archived-session-delete`, recheck residency, delete with persistence, then remove archive membership using the registry adapter.

Run GREEN: `npm test -- test/archive-service.test.js --test-name-pattern='deletes only the selected cold'`
Expected: PASS.

- [ ] **Step 3: Write failing deferred-delete and sweep tests.**

~~~js
test('defers a resident session when disposal cannot be verified', async () => {
  const pending = memoryPendingStore()
  const result = await new ArchiveService(fakeRuntime({ archived: ['a'], resident: ['a'], disposeSucceeds: false }), pending).delete(['a'])
  assert.deepEqual(result.pending, ['a'])
  assert.deepEqual(await pending.list(), ['a'])
})

test('sweeps a still-archived pending record after a safe restart', async () => {
  const pending = memoryPendingStore(['a'])
  await new ArchiveService(fakeRuntime({ archived: ['a'], cold: ['a'] }), pending).sweepPending()
  assert.deepEqual(await pending.list(), [])
})
~~~

- [ ] **Step 4: Verify RED, implement atomic pending records, and verify GREEN.**

Run RED: `npm test -- test/archive-service.test.js --test-name-pattern='defers|sweeps'`
Expected: FAIL because deferred recovery is missing.

Write `{ version: 2, records: [{ id, phase }] }` to a temporary sibling file then rename it over the queue. Persist `prepared` before any cancellation or deletion, then `removing-files` before physical removal and `files-removed` after absence is confirmed. Every pending-store write, read, phase update, and sweep uses the same opaque-ID validation as public mutations; invalid legacy IDs are discarded without filesystem work. A sweep skips IDs no longer archived, retains records that still cannot be safely disposed, and can clear an archived registry ghost after a completed removal even if persistence no longer lists the header. The resolved artifact must realpath under the configured managed session root and match `<root>/<opaque-id>/session.json`; any other location, including a symlink escape, remains pending.

Run GREEN: `npm test -- test/archive-service.test.js`
Expected: PASS.

- [ ] **Step 5: Commit.**

~~~bash
git add lib/pending-store.js lib/archive-service.js test/archive-service.test.js
git commit -m "feat: delete archived sessions safely"
~~~

### Task 4: Stream backups and bind guarded host routes

**Files:**
- Create: `lib/export-zip.js`, `lib/index.js`, `test/export-zip.test.js`, `test/host-routes.test.js`

**Interfaces:**
- `createExportStream(records, persistence)` returns `{ stream, filename }`.
- Routes live under `/plugins/dsh-archive-manager/{state,unarchive,export,delete}`.

- [ ] **Step 1: Write a failing ZIP test.**

~~~js
test('exports only selected artifacts with a manifest', async () => {
  const zip = await collectZip(createExportStream([{ id: 'a', title: 'Old work' }], fakePersistence()))
  assert.deepEqual(await readZipJson(zip, 'manifest.json'), { format: 'dsh-archive-manager-export', version: 1, sessionIds: ['a'] })
  assert.equal(await zipHas(zip, 'sessions/a/session.jsonl'), true)
})
~~~

- [ ] **Step 2: Verify RED, implement bounded export, and verify GREEN.**

Run RED: `npm test -- test/export-zip.test.js`
Expected: FAIL with missing `createExportStream`.

Implement `fflate` ZIP streaming, a 200-session limit, a 2 GiB total-artifact limit, JSON metadata, and entry names derived only from validated IDs.

Run GREEN: `npm test -- test/export-zip.test.js`
Expected: PASS.

- [ ] **Step 3: Write a failing host-route test.**

~~~js
test('rejects an unguarded delete and forwards a guarded delete', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService())
  assert.equal((await app.post('/plugins/dsh-archive-manager/delete', {})).status, 403)
  assert.equal((await app.post('/plugins/dsh-archive-manager/delete', { sessionIds: ['a'] }, { 'x-dsh-archive-manager': '1' })).status, 200)
})
~~~

- [ ] **Step 4: Verify RED, implement routes, and verify GREEN.**

Run RED: `npm test -- test/host-routes.test.js`
Expected: FAIL with missing `registerRoutes`.

Bind `GET state` as read-only; validate and guard every POST; map errors to public JSON; send export as an attachment.

Run GREEN: `npm test -- test/export-zip.test.js test/host-routes.test.js`
Expected: PASS.

- [ ] **Step 5: Commit.**

~~~bash
git add lib/export-zip.js lib/index.js test/export-zip.test.js test/host-routes.test.js package.json
git commit -m "feat: add export and guarded host routes"
~~~

### Task 5: Build the bilingual Settings page and release assets

**Files:**
- Create: `lib/client.js`, `test/client-state.test.js`, `.github/workflows/ci.yml`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`

**Interfaces:**
- `filterSessions(sessions, query)`, `groupSessions(sessions)`, and `createSelectionState()` are tested pure browser helpers.
- The UI registers `settings.section` ID `dsh-archive-manager` and label `已归档会话` / `Archived Sessions`.

- [ ] **Step 1: Write failing client-state tests.**

~~~js
test('filters by title, workspace name, workspace ID, and opaque ID', () => {
  assert.deepEqual(filterSessions(rows, 'medical').map((row) => row.id), ['a'])
  assert.deepEqual(filterSessions(rows, 'archive project').map((row) => row.id), ['a'])
  assert.deepEqual(filterSessions(rows, 'workspace-a').map((row) => row.id), ['a'])
  assert.deepEqual(filterSessions(rows, 'b2').map((row) => row.id), ['b2'])
})

test('submits destructive IDs only after confirmation', () => {
  const state = createSelectionState([{ id: 'a' }])
  state.requestDelete(['a'])
  assert.equal(state.consumeConfirmedDelete(), null)
  state.confirmDelete()
  assert.deepEqual(state.consumeConfirmedDelete(), ['a'])
})
~~~

- [ ] **Step 2: Verify RED, implement helpers and UI, then verify GREEN.**

Run RED: `npm test -- test/client-state.test.js`
Expected: FAIL with missing client helpers.

Render loading, empty, error, action-pending, selection-count, export, restore, and delete states. The dialog gives exact count and irreversible copy. Disable actions for in-flight IDs.

Run GREEN: `npm test -- test/client-state.test.js`
Expected: PASS.

- [ ] **Step 3: Add docs, license, and CI.**

README must include:

~~~bash
dsh plugin --profile web add github:tempuspatia/dsh-archive-manager
~~~

CI uses `actions/setup-node@v4`, Node 22, and runs `npm ci`, `npm run lint`, `npm test`, and `npm run validate:package`. `SECURITY.md` uses GitHub private vulnerability reporting and contains no placeholder email address.

After Tasks 4 and 5 have created both declared entrypoints (`lib/index.js` and `lib/client.js`), add the `validate:package` script. It must validate the complete package manifest and assert that both entrypoint files exist; this is the release-facing check used below and in Task 6.

- [ ] **Step 4: Run full verification, smoke test, and commit.**

Run: `npm test && npm run lint && npm run validate:package && dsh --version`
Expected: all commands PASS and DSH prints `0.1.0-rc.8`.

Start DSH at a disposable port and verify the Settings page loads; use a disposable archived session to verify restore, export, and delete.

~~~bash
git add package.json lib/client.js test/client-state.test.js .github/workflows/ci.yml README.md CONTRIBUTING.md SECURITY.md LICENSE
git commit -m "feat: publish archive manager settings UI"
~~~

### Task 6: Create the public GitHub repository and v0.1.0 release

**Files:**
- Modify: `README.md` only if smoke testing changes an installation detail.

- [ ] **Step 1: Confirm a clean, verified release candidate.**

Run: `git status --short && npm test && npm run lint && npm run validate:package`
Expected: no status output and all commands PASS.

- [ ] **Step 2: Create and push the public GitHub repository.**

~~~bash
gh repo create tempuspatia/dsh-archive-manager --public --source=. --remote=origin --push --description "Manage archived DeepSeek Harness sessions safely."
~~~

- [ ] **Step 3: Tag and create the GitHub release.**

~~~bash
git tag -a v0.1.0 -m "dsh-archive-manager v0.1.0"
git push origin v0.1.0
gh release create v0.1.0 --title "v0.1.0" --generate-notes
~~~

- [ ] **Step 4: Verify the public surface.**

Run: `gh repo view tempuspatia/dsh-archive-manager --json url,visibility,defaultBranchRef`
Expected: public visibility, URL `https://github.com/tempuspatia/dsh-archive-manager`, default branch `main`.

## Plan Self-Review

- **Spec coverage:** Tasks 1–4 implement guarded host operations and safety; Task 5 implements the browser UI, local verification, bilingual docs, license, and CI; Task 6 creates the requested public repository and release.
- **Placeholder scan:** This plan contains no unresolved placeholders or deferred implementation markers.
- **Type consistency:** `ArchiveService` owns `list`, `unarchive`, `delete`, and `sweepPending`; `requireSessionIds` supplies all mutation targets; the browser calls only namespaced routes returning public result shapes.
