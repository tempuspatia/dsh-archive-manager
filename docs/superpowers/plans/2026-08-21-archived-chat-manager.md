# Archived Chat Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and install a private DSH Web-profile plugin that lists archived sessions by project, restores them, and permanently deletes a selected archived session after a simple confirmation dialog.

**Architecture:** A host-side Node plugin owns archival storage reads and mutations, exposing a small JSON-only API to the browser. A client-side React entry registers an additive DSH `settings.section` and calls those endpoints; it never reads the session filesystem itself. The host uses the actual DSH home and session roots supplied by its configuration, serializes mutations, and never targets a project workspace for deletion.

**Tech Stack:** Node.js 22, plain JavaScript, `node:test`, DSH 0.1.0-rc.6 Cordis host/client plugins, React provided by DSH, YAML profile patch.

**Spec:** `docs/superpowers/specs/2026-08-21-archived-chat-manager-design.md`

## Global Constraints

- Target only the installed DSH Web profile; do not patch DSH core packages.
- Add a Settings page, not a sidebar replacement.
- Use configured storage roots; never hard-code a user home path.
- Return only session title, ID, workspace metadata, and archive status to the browser; never return messages, tool results, credentials, or raw log content.
- Restore only removes archive membership and preserves the session log and workspace ordering.
- Permanent deletion is available only for an archived session, requires a click-through confirmation modal, and never deletes a project or workspace directory.
- All storage mutations must be serialized, fail loudly, and leave unrelated sessions untouched.
- Tests must use a temporary fake DSH home and must not read or mutate real `~/.dsh` data.

---

## File Structure

- `package.json` — private plugin metadata and test/build scripts.
- `cordis.yml` — declares the host entry and the DSH client entry.
- `cordis.patch.yml` — additive loader entry for the Web profile.
- `lib/archive-store.js` — filesystem-backed archive inventory, restore, and deletion transaction.
- `lib/index.js` — DSH host plugin; validates RPC input and bridges the archive store to DSH runtime state.
- `lib/client.js` — DSH settings-page plugin and confirmation UI.
- `test/helpers/fake-dsh-home.js` — fixture writer for a workspace store and isolated session artifacts.
- `test/archive-store.test.js` — host-side archive/restore/delete behavior.
- `test/client.test.js` — client state helpers and confirmation gate behavior.
- `README.md` — local install, restart, use, and uninstall instructions.
- `scripts/install-web-profile.mjs` — idempotently adds this private package and its loader entry to the Web profile.

### Task 1: Create the package contract and isolated test fixture

**Files:**
- Create: `package.json`
- Create: `cordis.yml`
- Create: `cordis.patch.yml`
- Create: `test/helpers/fake-dsh-home.js`
- Create: `test/package-contract.test.js`

**Interfaces:**
- Produces `createFakeDshHome({ workspaces, archivedSessionIds, sessions })`, returning `{ root, workspaceStorePath, sessionRoot, sessionPaths }`.
- Produces DSH plugin entry points `index.js` (host) and `client.js` (browser) declared through the package metadata.

- [ ] **Step 1: Write the failing package-contract test**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('declares a host and client DSH plugin entry', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
  assert.equal(manifest.private, true)
  assert.equal(manifest.main, './lib/index.js')
  assert.equal(manifest.dsh.client, './lib/client.js')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- test/package-contract.test.js`

Expected: FAIL because the package manifest does not exist.

- [ ] **Step 3: Add the smallest package and fixture implementation**

```js
export async function createFakeDshHome({ workspaces = [], archivedSessionIds = [], sessions = [] } = {}) {
  // Create a unique temporary root with storages/workspace.json and
  // sessions/<project-key>/<session-id>/session.jsonl.zstd placeholders.
  // Return only the paths tests need; no test reads a real DSH location.
}
```

Use a private ESM package with `node --test` as the test command, declare `./lib/index.js` as `main`, declare `./lib/client.js` under `dsh.client`, and add the two DSH loader declarations to `cordis.yml`.

- [ ] **Step 4: Run the package-contract test to verify it passes**

Run: `npm test -- test/package-contract.test.js`

Expected: PASS.

- [ ] **Step 5: Commit the contract scaffold**

```bash
git add package.json cordis.yml cordis.patch.yml test/helpers/fake-dsh-home.js test/package-contract.test.js
git commit -m "chore: scaffold DSH archive manager plugin"
```

### Task 2: Implement the isolated archive-store transaction layer

**Files:**
- Create: `lib/archive-store.js`
- Create: `test/archive-store.test.js`

**Interfaces:**
- Consumes: `new ArchiveStore({ workspaceStorePath, sessionRoot })`.
- Produces: `list(): Promise<ArchivedSession[]>`, `restore(sessionId): Promise<ArchivedSession[]>`, and `delete(sessionId): Promise<ArchivedSession[]>`.
- `ArchivedSession` is `{ id: string, title: string, workspaceId: string | null, workspaceTitle: string | null, workspacePath: string | null, artifactPath: string }`.

- [ ] **Step 1: Write the failing list/grouping test**

```js
test('lists only archive-set sessions with workspace metadata', async () => {
  const fixture = await createFakeDshHome({
    workspaces: [{ id: 'rt1', title: 'RT1', path: '/work/RT1', sessionIds: ['a', 'b'] }],
    archivedSessionIds: ['a'],
    sessions: [{ id: 'a', projectKey: 'RT1', title: 'Translate status' }, { id: 'b', projectKey: 'RT1', title: 'Visible chat' }],
  })
  const rows = await new ArchiveStore(fixture).list()
  assert.deepEqual(rows.map(({ id, workspaceTitle }) => ({ id, workspaceTitle })), [{ id: 'a', workspaceTitle: 'RT1' }])
})
```

- [ ] **Step 2: Run the list test to verify it fails**

Run: `npm test -- test/archive-store.test.js --test-name-pattern='lists only archive-set'`

Expected: FAIL because `ArchiveStore` is not exported.

- [ ] **Step 3: Implement listing with strict path validation**

```js
async list() {
  const state = await this.#readWorkspaceState()
  return Promise.all(state.global.archivedSessionIds.map((id) => this.#recordForArchivedId(id, state)))
}
```

`#recordForArchivedId` must derive the artifact path below `sessionRoot`, reject a path that escapes `sessionRoot`, and project only the metadata listed in `ArchivedSession`.

- [ ] **Step 4: Run the list test to verify it passes**

Run: `npm test -- test/archive-store.test.js --test-name-pattern='lists only archive-set'`

Expected: PASS.

- [ ] **Step 5: Write the failing restore test**

```js
test('restore removes only the selected ID from the archive set', async () => {
  const fixture = await createFakeDshHome({ archivedSessionIds: ['a', 'b'], sessions: [{ id: 'a' }, { id: 'b' }] })
  const store = new ArchiveStore(fixture)
  await store.restore('a')
  assert.deepEqual(await store.archivedIds(), ['b'])
  assert.equal(await fixture.sessionPaths.a.exists(), true)
})
```

- [ ] **Step 6: Run the restore test to verify it fails**

Run: `npm test -- test/archive-store.test.js --test-name-pattern='restore removes'`

Expected: FAIL because `restore` does not exist.

- [ ] **Step 7: Implement serialized restore**

```js
restore(sessionId) {
  return this.#serial(() => this.#mutateArchiveSet(sessionId, (ids) => ids.filter((id) => id !== sessionId)))
}
```

Reject an unknown or non-archived ID before writing and preserve the full workspace store otherwise.

- [ ] **Step 8: Run the restore test to verify it passes**

Run: `npm test -- test/archive-store.test.js --test-name-pattern='restore removes'`

Expected: PASS.

- [ ] **Step 9: Write failing delete success and failure tests**

```js
test('delete removes only the selected archived artifact and every registry reference', async () => {
  // assert a is absent from archive IDs and all workspace sessionIds, its artifact is absent,
  // and b plus its artifact remain.
})

test('delete leaves the registry unchanged when its artifact cannot be removed', async () => {
  // simulate a removal error and assert the archive set still includes a.
})
```

- [ ] **Step 10: Run deletion tests to verify they fail**

Run: `npm test -- test/archive-store.test.js --test-name-pattern='delete'`

Expected: FAIL because `delete` does not exist.

- [ ] **Step 11: Implement the deletion transaction**

```js
async delete(sessionId) {
  return this.#serial(async () => {
    const record = await this.#requireArchivedRecord(sessionId)
    await this.#removeArtifact(record.artifactPath)
    return this.#writeStateWithoutSession(sessionId)
  })
}
```

`#removeArtifact` must only receive the validated per-session artifact directory. `#writeStateWithoutSession` removes the ID from `global.archivedSessionIds` and every `tables.workspaces[*].sessionIds` list, but never removes a workspace record.

- [ ] **Step 12: Run all archive-store tests to verify they pass**

Run: `npm test -- test/archive-store.test.js`

Expected: PASS with all list, restore, rejection, deletion, and failure-atomicity tests green.

- [ ] **Step 13: Commit the transaction layer**

```bash
git add lib/archive-store.js test/archive-store.test.js
git commit -m "feat: manage archived DSH session storage"
```

### Task 3: Expose the transaction layer through the DSH host plugin

**Files:**
- Create: `lib/index.js`
- Create: `test/host-plugin.test.js`

**Interfaces:**
- Consumes: `createArchiveManager({ workspaceStorePath, sessionRoot })` from `lib/archive-store.js`.
- Produces the host endpoints `archived.list`, `archived.restore({ sessionId })`, and `archived.delete({ sessionId })`.
- Every endpoint returns `{ sessions: ArchivedSession[] }`; errors are `{ code: 'ARCHIVED_SESSION_NOT_FOUND' | 'ARCHIVE_STORAGE_ERROR', message: string }`.

- [ ] **Step 1: Write the failing host registration test**

```js
test('registers list, restore, and delete handlers with JSON-only payloads', async () => {
  const handlers = new Map()
  const plugin = createHostPlugin({ store: fakeStore, register: (name, fn) => handlers.set(name, fn) })
  await plugin.start()
  assert.deepEqual([...handlers.keys()], ['archived.list', 'archived.restore', 'archived.delete'])
  await assert.rejects(() => handlers.get('archived.delete')({}), { code: 'ARCHIVED_SESSION_NOT_FOUND' })
})
```

- [ ] **Step 2: Run the host registration test to verify it fails**

Run: `npm test -- test/host-plugin.test.js`

Expected: FAIL because `createHostPlugin` does not exist.

- [ ] **Step 3: Implement the host adapter**

```js
export function createHostPlugin({ store, register }) {
  return {
    start() {
      register('archived.list', async () => ({ sessions: await store.list() }))
      register('archived.restore', async ({ sessionId }) => ({ sessions: await store.restore(requireSessionId(sessionId)) }))
      register('archived.delete', async ({ sessionId }) => ({ sessions: await store.delete(requireSessionId(sessionId)) }))
    },
  }
}
```

Bind the adapter to the DSH host's package-private RPC mechanism using the actual `harness.handle` contract, and resolve paths from plugin configuration passed by the profile rather than constants.

- [ ] **Step 4: Run the host tests to verify they pass**

Run: `npm test -- test/host-plugin.test.js`

Expected: PASS.

- [ ] **Step 5: Commit the host integration**

```bash
git add lib/index.js test/host-plugin.test.js cordis.yml
git commit -m "feat: add DSH archive manager host API"
```

### Task 4: Build the Archived Chats settings page

**Files:**
- Create: `lib/client.js`
- Create: `test/client.test.js`

**Interfaces:**
- Consumes: `host.call('archived.list' | 'archived.restore' | 'archived.delete', payload)`.
- Produces: `filterArchivedSessions(sessions, query)`, `groupArchivedSessions(sessions)`, and a `ArchivedChatsSection` registered as `settings.section` with id `archived-chats`.

- [ ] **Step 1: Write failing client state tests**

```js
test('filters archived rows by title, workspace path, or session ID', () => {
  assert.deepEqual(filterArchivedSessions(rows, 'rt1').map((row) => row.id), ['a'])
  assert.deepEqual(filterArchivedSessions(rows, 'b').map((row) => row.id), ['b'])
})

test('does not call delete until the confirmation button is activated', async () => {
  const actions = createArchivedActions(host)
  actions.requestDelete(rows[0])
  assert.equal(host.calls.length, 0)
  await actions.confirmDelete()
  assert.deepEqual(host.calls[0], ['archived.delete', { sessionId: 'a' }])
})
```

- [ ] **Step 2: Run the client tests to verify they fail**

Run: `npm test -- test/client.test.js`

Expected: FAIL because the filtering and action helpers do not exist.

- [ ] **Step 3: Implement pure filtering, grouping, and confirmation state**

```js
export function filterArchivedSessions(rows, query) {
  const needle = query.trim().toLowerCase()
  return needle === '' ? rows : rows.filter((row) => [row.title, row.workspacePath, row.id].some((value) => value?.toLowerCase().includes(needle)))
}
```

Keep `pendingDelete` separate from `busySessionId`; `confirmDelete` must clear the modal only after the host mutation succeeds or reports an error.

- [ ] **Step 4: Run the client-state tests to verify they pass**

Run: `npm test -- test/client.test.js`

Expected: PASS.

- [ ] **Step 5: Register the DSH UI and render the accessibility-safe page**

Use `React.createElement` (no JSX) and register one additive `settings.section` entry. Render search as a labelled input; groups as headings; restore/delete buttons with the session title in their accessible names; and a modal with keyboard-focusable Cancel and Delete permanently buttons.

- [ ] **Step 6: Add and run a client registration smoke test**

```js
test('registers one Archived Chats settings section', () => {
  const entries = []
  registerClientPlugin({ registerSection: (entry) => entries.push(entry) })
  assert.deepEqual(entries.map((entry) => entry.id), ['archived-chats'])
})
```

Run: `npm test -- test/client.test.js`

Expected: PASS.

- [ ] **Step 7: Commit the settings page**

```bash
git add lib/client.js test/client.test.js
git commit -m "feat: add archived chats settings page"
```

### Task 5: Add local install automation and perform end-to-end verification

**Files:**
- Create: `scripts/install-web-profile.mjs`
- Create: `README.md`
- Modify: `package.json`
- Modify: `test/package-contract.test.js`

**Interfaces:**
- Consumes `node scripts/install-web-profile.mjs --profile /Users/majaxstudio/.dsh/profiles/web`.
- Produces an idempotent profile dependency and a single `dsh-archive-manager` loader entry.

- [ ] **Step 1: Write the failing installer idempotency test**

```js
test('adds exactly one dependency and loader entry on repeated installation', async () => {
  const profile = await createProfileFixture()
  await installIntoProfile(profile)
  await installIntoProfile(profile)
  assert.equal(await countLoaderEntries(profile, 'dsh-archive-manager'), 1)
})
```

- [ ] **Step 2: Run the installer test to verify it fails**

Run: `npm test -- test/package-contract.test.js --test-name-pattern='adds exactly one dependency'`

Expected: FAIL because the installer does not exist.

- [ ] **Step 3: Implement the profile installer and documentation**

The installer must resolve the input profile path, reject any profile without a `package.json` and `cordis.patch.yml`, add this project as a local `file:` dependency, and merge exactly one additive loader entry. The README must document install, restart, Settings location, restore semantics, permanent-delete scope, and uninstall.

- [ ] **Step 4: Run the installer test to verify it passes**

Run: `npm test -- test/package-contract.test.js --test-name-pattern='adds exactly one dependency'`

Expected: PASS.

- [ ] **Step 5: Run all automated verification**

Run: `npm test && npm run build && dsh --profile web --dump-config`

Expected: all tests pass, static checks exit 0, and the composed profile includes a single `dsh-archive-manager` entry without disabling a shipped plugin.

- [ ] **Step 6: Install and manually verify against a disposable archive fixture**

Run: `node scripts/install-web-profile.mjs --profile /Users/majaxstudio/.dsh/profiles/web`

Restart DSH Web, open Settings → Archived Chats, and verify a disposable archived session can be listed, restored, and deleted after one confirmation click. Do not delete any pre-existing user session during this check.

- [ ] **Step 7: Commit documentation and installer**

```bash
git add scripts/install-web-profile.mjs README.md package.json test/package-contract.test.js cordis.patch.yml
git commit -m "docs: add archive manager installation guide"
```

## Plan Self-Review

- Spec coverage: Tasks 2–4 cover listing, grouping, search, restore, delete confirmation, and scope boundaries. Tasks 3 and 5 cover private RPC, DSH configuration, restart, and local installation. Task 5 adds full verification and a disposable-session manual test.
- Placeholder scan: no deferred implementation markers or unnamed error handling remain.
- Type consistency: every client call uses `archived.list`, `archived.restore`, or `archived.delete`; every host response is `{ sessions: ArchivedSession[] }`; `ArchiveStore` is the only component allowed to mutate session artifacts.
