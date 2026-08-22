import assert from 'node:assert/strict'
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ArchiveService } from '../lib/archive-service.js'
import { fakeRuntime, memoryPendingStore } from './helpers/fake-runtime.js'

async function createArchivedArtifact(t, id) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-'))
  const directory = join(root, id)
  await mkdir(directory)
  const path = join(directory, 'session.json')
  await writeFile(path, '{}')
  t.after(() => rm(root, { recursive: true, force: true }))
  return { directory, path }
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

test('deletes only the selected cold archived artifact through persistence', async (t) => {
  const artifactA = await createArchivedArtifact(t, 'a')
  const artifactB = await createArchivedArtifact(t, 'b')
  const runtime = fakeRuntime({
    archived: ['a', 'b'],
    sessions: [{ id: 'a' }, { id: 'b' }],
    locations: {
      a: { path: artifactA.path },
      b: { path: artifactB.path },
    },
  })

  const result = await new ArchiveService(runtime, memoryPendingStore()).delete(['a'])

  assert.deepEqual(result, { succeeded: ['a'], pending: [], failed: [] })
  await assert.rejects(access(artifactA.directory))
  await access(artifactB.directory)
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, ['b'])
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
  })

  await new ArchiveService(runtime, pending).sweepPending()

  assert.deepEqual(await pending.list(), [])
  assert.deepEqual(runtime.workspaceRegistry.state.archivedSessionIds, [])
  await assert.rejects(access(artifact.directory))
})
