import assert from 'node:assert/strict'
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { ArchiveService } from '../lib/archive-service.js'
import { fakeRuntime, memoryPendingStore } from './helpers/fake-runtime.js'

async function loadClientHelpers() {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let clientModule
  const window = {
    __ModuleLoader__: {
      load(definition) {
        clientModule = definition.factory((specifier) => {
          if (specifier === 'react/jsx-runtime' || specifier === 'react') return {}
          throw new Error(`Unexpected client dependency: ${specifier}`)
        })
      },
    },
  }
  runInNewContext(source, { window })
  return clientModule
}

async function createArchivedArtifact(t, id, {
  root = undefined,
  projectKey = '_no-cwd',
  compression = 'zstd',
} = {}) {
  const ownedRoot = root ?? await mkdtemp(join(tmpdir(), 'dsh-archive-manager-'))
  const projectDirectory = join(ownedRoot, projectKey)
  const directory = join(projectDirectory, id)
  await mkdir(directory, { recursive: true })
  const path = join(directory, compression === 'zstd' ? 'session.jsonl.zstd' : 'session.jsonl')
  await writeFile(path, '{}')
  if (root === undefined) t.after(() => rm(ownedRoot, { recursive: true, force: true }))
  return { root: ownedRoot, projectDirectory, directory, path }
}

test('projects only archived sessions with workspace metadata', async () => {
  const service = new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [
      {
        id: 'a',
        title: 'Old work',
        createdAt: '2026-08-22T00:00:00.000Z',
        internalContent: 'must not be projected',
      },
      { id: 'b', title: 'Visible work' },
    ],
    workspaces: [{
      id: 'workspace-a',
      title: 'Archive project',
      path: '/projects/archive',
      sessionIds: ['a'],
    }],
  }), memoryPendingStore())

  assert.deepEqual(await service.list(), {
    sessions: [{
      id: 'a',
      title: 'Old work',
      createdAt: '2026-08-22T00:00:00.000Z',
      workspaceId: 'workspace-a',
      workspaceName: 'Archive project',
      archived: true,
    }],
  })
})

test('projects a stale archived ID as an unavailable session', async () => {
  const service = new ArchiveService(
    fakeRuntime({ archived: ['missing'] }),
    memoryPendingStore(),
  )

  assert.deepEqual(await service.list(), {
    sessions: [{
      id: 'missing',
      title: 'Unavailable session',
      createdAt: null,
      workspaceId: null,
      workspaceName: null,
      archived: true,
    }],
  })
})

test('projects the latest rc.8 session title event for title search without leaking its payload', async () => {
  const service = new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{
      version: 0,
      id: 'a',
      createdAt: 1_777_000_000_000,
      cwd: '/private/project',
    }],
    inspections: {
      a: {
        meta: {
          version: 0,
          id: 'a',
          createdAt: 1_777_000_000_000,
          cwd: '/private/project',
        },
        events: [
          {
            type: 'session/title',
            seq: 4,
            time: 1_777_000_001_000,
            data: {
              title: 'First private draft',
              messageSeqs: [0],
              source: { kind: 'fallback' },
            },
          },
          {
            type: 'session/title',
            seq: 9,
            time: 1_777_000_002_000,
            data: {
              title: 'Quarterly launch plan',
              messageSeqs: [],
              source: { kind: 'user' },
              internalPath: '/private/project/secret.txt',
            },
          },
        ],
      },
    },
  }), memoryPendingStore())

  const state = await service.list()
  const { filterSessions } = await loadClientHelpers()

  assert.equal(state.sessions[0].title, 'Quarterly launch plan')
  assert.deepEqual(Array.from(filterSessions(state.sessions, 'quarterly'), (row) => row.id), ['a'])
  assert.equal(JSON.stringify(state).includes('/private/project'), false)
  assert.equal(JSON.stringify(state).includes('messageSeqs'), false)
})

test('falls back safely when an archived title inspection is unavailable', async () => {
  const service = new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    inspectError: new Error('failed reading /private/project/session.jsonl.zstd'),
  }), memoryPendingStore())

  assert.equal((await service.list()).sessions[0].title, 'Unavailable session')
})

test('hides a pending deletion while a stale unarchive safely cancels it', async () => {
  const pending = memoryPendingStore(['a'])
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a', title: 'Pending' }, { id: 'b', title: 'Visible' }],
  })
  const service = new ArchiveService(runtime, pending)

  assert.deepEqual((await service.list()).sessions.map((row) => row.id), ['b'])

  await service.unarchive(['a'])

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['b'])
  assert.deepEqual(await pending.list(), [])
})

test('unarchives only selected IDs and cancels their pending deletion', async () => {
  const pending = memoryPendingStore(['a'])
  const runtime = fakeRuntime({ archived: ['a', 'b'] })

  await new ArchiveService(runtime, pending).unarchive(['a'])

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['b'])
  assert.deepEqual(await pending.list(), [])
})

test('does not mutate the registry when any selected ID is no longer archived', async () => {
  const runtime = fakeRuntime({ archived: ['a'] })
  const service = new ArchiveService(runtime, memoryPendingStore(['a']))

  await assert.rejects(
    service.unarchive(['a', 'missing']),
    { code: 'SESSION_NOT_ARCHIVED' },
  )
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['a'])
})

test('leaves archive membership unchanged when pending deletion cancellation fails', async () => {
  const runtime = fakeRuntime({ archived: ['a', 'b'] })
  const pending = memoryPendingStore(['a'], {
    removeError: new Error('pending removal failed'),
  })

  await assert.rejects(new ArchiveService(runtime, pending).unarchive(['a']))

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['a', 'b'])
  assert.equal(runtime.workspaceRegistry.setStateCalls, 0)
  assert.deepEqual(await pending.list(), ['a'])
})

test('leaves a restored session archived but no longer pending when registry persistence fails', async () => {
  const runtime = fakeRuntime({
    archived: ['a'],
    setStateError: new Error('registry persistence failed'),
  })
  const pending = memoryPendingStore(['a'])

  await assert.rejects(new ArchiveService(runtime, pending).unarchive(['a']))

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['a'])
  assert.deepEqual(await pending.list(), [])
})

test('deletes only the selected cold rc.8 zstd artifact through persistence', async (t) => {
  const artifactA = await createArchivedArtifact(t, 'a')
  const artifactB = await createArchivedArtifact(t, 'b')
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    locations: {
      a: { path: artifactA.path },
      b: { path: artifactB.path },
    },
    managedSessionRoot: artifactA.root,
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a'])

  assert.deepEqual(result, { succeeded: ['a'], pending: [], failed: [] })
  await assert.rejects(access(artifactA.directory))
  await access(artifactB.directory)
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['b'])
})

test('cleans rc.8 workspace accounting and runtime caches after physical deletion', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a')
  const registryCaches = {
    headers: new Map([['a', { id: 'a' }], ['b', { id: 'b' }]]),
    sessionPaths: new Map([['a', '/project'], ['b', '/project']]),
    invalidSessionPaths: new Map([['a', 'stale'], ['b', 'stale']]),
  }
  const prepared = new Set(['a', 'b'])
  const persistenceCoordinator = {
    states: new Map([['a', { cursor: 1 }], ['b', { cursor: 1 }]]),
    preparations: {
      invalidate(id) {
        prepared.delete(String(id))
      },
    },
  }
  const projectionTable = new Map([['a', { rows: {} }], ['b', { rows: {} }]])
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
    workspaces: [{
      id: 'workspace-a',
      title: 'Project',
      sessionIds: ['a', 'b'],
    }],
    registryCaches,
    persistenceCoordinator,
    sessionProjectionCache: { table: projectionTable },
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a'])

  assert.deepEqual(result, { succeeded: ['a'], pending: [], failed: [] })
  assert.deepEqual(runtime.workspaceRegistry.list()[0].sessionIds, ['b'])
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['b'])
  for (const cache of Object.values(registryCaches)) {
    assert.equal(cache.has('a'), false)
    assert.equal(cache.has('b'), true)
  }
  assert.equal(persistenceCoordinator.states.has('a'), false)
  assert.equal(persistenceCoordinator.states.has('b'), true)
  assert.equal(prepared.has('a'), false)
  assert.equal(prepared.has('b'), true)
  assert.equal(projectionTable.has('a'), false)
  assert.equal(projectionTable.has('b'), true)
})

test('reports selected bulk deletion outcomes without exposing artifact paths', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a')
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    resident: ['b'],
    disposeSucceeds: false,
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a', 'b', 'missing'])

  assert.deepEqual(result, {
    succeeded: ['a'],
    pending: ['b'],
    failed: [{
      id: 'missing',
      code: 'SESSION_NOT_ARCHIVED',
      message: 'The selected session is no longer archived.',
    }],
  })
  assert.equal(JSON.stringify(result).includes(artifact.root), false)
})

test('deletes every archived session when the full archive selection is submitted', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-all-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const artifactA = await createArchivedArtifact(t, 'a', { root })
  const artifactB = await createArchivedArtifact(t, 'b', { root })
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    locations: {
      a: { path: artifactA.path },
      b: { path: artifactB.path },
    },
    managedSessionRoot: root,
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(
    runtime.workspaceRegistry.state.archivedSessionIds,
  )

  assert.deepEqual(result, { succeeded: ['a', 'b'], pending: [], failed: [] })
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, [])
  await assert.rejects(access(artifactA.directory))
  await assert.rejects(access(artifactB.directory))
})

test('accepts the shortest rc.8 project key derived from header cwd', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a', { projectKey: '--a--' })
  const runtime = fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a', cwd: '/a' }],
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a'])

  assert.deepEqual(result, { succeeded: ['a'], pending: [], failed: [] })
  await assert.rejects(access(artifact.directory))
})

test('defers a resident session when disposal cannot be verified', async () => {
  const pending = memoryPendingStore()
  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    resident: ['a'],
    disposeSucceeds: false,
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  assert.deepEqual(await pending.list(), ['a'])
})

test('defers deletion when persistence cannot resolve an archived artifact', async () => {
  const pending = memoryPendingStore()
  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    listError: new Error('persistence unavailable'),
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  assert.deepEqual(await pending.list(), ['a'])
})

test('sweeps a still-archived pending record after a safe restart', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a')
  const pending = memoryPendingStore(['a'])
  const runtime = fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
  })

  await new ArchiveService(runtime, pending).sweepPending()

  assert.deepEqual(await pending.list(), [])
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, [])
  await assert.rejects(access(artifact.directory))
})

test('defers a hostile located artifact outside the managed session root', async (t) => {
  const managed = await createArchivedArtifact(t, 'managed')
  const hostile = await createArchivedArtifact(t, 'a')
  const pending = memoryPendingStore()
  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    locations: { a: { path: hostile.path } },
    managedSessionRoot: managed.root,
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  await access(hostile.directory)
})

test('does not cancel a resident session when pending persistence fails', async () => {
  const runtime = fakeRuntime({ archived: ['a'], resident: ['a'] })
  const result = await new ArchiveService(runtime, memoryPendingStore([], {
    addError: new Error('pending store unavailable'),
  })).delete(['a'])

  assert.deepEqual(result, {
    succeeded: [],
    pending: [],
    failed: [{
      id: 'a',
      code: 'PENDING_STORE_UNAVAILABLE',
      message: 'Deletion could not be deferred safely.',
    }],
  })
  assert.deepEqual(runtime.lifecycle.cancelledIds, [])
  assert.equal(runtime.isResident('a'), true)
})

test('flushes a cancelled resident session before deferring an idle failure', async () => {
  const pending = memoryPendingStore()
  const runtime = fakeRuntime({
    archived: ['a'],
    resident: ['a'],
    idleError: new Error('idle failed'),
  })

  const result = await new ArchiveService(runtime, pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  assert.deepEqual(runtime.lifecycle.cancelledIds, ['a'])
  assert.deepEqual(runtime.lifecycle.flushedIds, ['a'])
})

test('defers a symlink escape from the managed session root', async (t) => {
  const managed = await createArchivedArtifact(t, 'managed')
  const outside = await createArchivedArtifact(t, 'a')
  const escapedDirectory = join(managed.projectDirectory, 'a')
  await symlink(outside.directory, escapedDirectory)
  const pending = memoryPendingStore()
  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    locations: { a: { path: join(escapedDirectory, 'session.jsonl.zstd') } },
    managedSessionRoot: managed.root,
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  await access(outside.directory)
})

test('sweeps a post-removal pending phase without a persistence header', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a')
  await rm(artifact.directory, { recursive: true })
  const pending = memoryPendingStore([{
    id: 'a',
    phase: 'removing-files',
    directory: '_no-cwd/a',
  }])
  const runtime = fakeRuntime({
    archived: ['a'],
    managedSessionRoot: artifact.root,
  })

  await new ArchiveService(runtime, pending).sweepPending()

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, [])
  assert.deepEqual(await pending.list(), [])
})

test('refuses an artifact directly beneath the managed root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-root-artifact-'))
  const path = join(root, 'session.jsonl.zstd')
  await writeFile(path, '{}')
  t.after(() => rm(root, { recursive: true, force: true }))
  const pending = memoryPendingStore()

  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    locations: { a: { path } },
    managedSessionRoot: root,
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  await access(path)
})

test('refuses a valid-looking project sibling that does not match header cwd', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a', { projectKey: '--other--' })
  const pending = memoryPendingStore()

  const result = await new ArchiveService(fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a', cwd: '/project' }],
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
  }), pending).delete(['a'])

  assert.deepEqual(result, { succeeded: [], pending: ['a'], failed: [] })
  await access(artifact.directory)
})

test('does not recover a removed phase through a traversal pending directory', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-traversal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pending = memoryPendingStore([{
    id: 'a',
    phase: 'removing-files',
    directory: '../victim/a',
  }])
  const runtime = fakeRuntime({ archived: ['a'], managedSessionRoot: root })

  await new ArchiveService(runtime, pending).sweepPending()

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['a'])
  assert.deepEqual(await pending.list(), ['a'])
})

test('does not recover through a pending project symlink escaping the root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-symlink-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-pending-outside-'))
  await symlink(outside, join(root, '_no-cwd'))
  t.after(() => rm(root, { recursive: true, force: true }))
  t.after(() => rm(outside, { recursive: true, force: true }))
  const pending = memoryPendingStore([{
    id: 'a',
    phase: 'files-removed',
    directory: '_no-cwd/a',
  }])
  const runtime = fakeRuntime({ archived: ['a'], managedSessionRoot: root })

  await new ArchiveService(runtime, pending).sweepPending()

  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['a'])
  assert.deepEqual(await pending.list(), ['a'])
})

test('cancels a pending deletion when archive membership changes before removal', async (t) => {
  const artifact = await createArchivedArtifact(t, 'a')
  const pending = memoryPendingStore()
  const runtime = fakeRuntime({
    archived: ['a'],
    sessions: [{ id: 'a' }],
    locations: { a: { path: artifact.path } },
    managedSessionRoot: artifact.root,
    onLocate(registry) {
      registry.state = { ...registry.state, archivedSessionIds: [] }
    },
  })

  const result = await new ArchiveService(runtime, pending).delete(['a'])

  assert.equal(result.failed[0].code, 'SESSION_NOT_ARCHIVED')
  assert.deepEqual(await pending.list(), [])
  await access(artifact.directory)
})

test('ignores an invalid legacy pending ID without touching an adjacent artifact', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-traversal-'))
  const managedRoot = join(root, 'managed')
  const victimDirectory = join(root, 'victim')
  const victimPath = join(victimDirectory, 'session.json')
  await mkdir(managedRoot)
  await mkdir(victimDirectory)
  await writeFile(victimPath, '{}')
  t.after(() => rm(root, { recursive: true, force: true }))

  const pending = memoryPendingStore(['../victim'])
  const runtime = fakeRuntime({
    archived: ['../victim'],
    sessions: [{ id: '../victim' }],
    locations: { '../victim': { path: victimPath } },
    managedSessionRoot: managedRoot,
  })

  await new ArchiveService(runtime, pending).sweepPending()

  await access(victimDirectory)
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['../victim'])
  assert.deepEqual(await pending.list(), [])
})
