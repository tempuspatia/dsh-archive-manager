import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { ArchiveManagerError } from '../lib/contracts.js'
import { createExportStream as createRealExportStream } from '../lib/export-zip.js'
import { apply, registerRoutes } from '../lib/index.js'

const prefix = '/plugins/dsh-archive-manager'

function fakeRouter() {
  const routes = new Map()
  return {
    register({ path, handler }) {
      routes.set(path, handler)
    },
    handler(path) {
      return routes.get(path)
    },
    async request(method, path, body, headers = {}) {
      const response = {
        status: undefined,
        headers: undefined,
        text: undefined,
        writeHead(status, responseHeaders) {
          this.status = status
          this.headers = responseHeaders
        },
        end(value = '') {
          this.text = String(value)
        },
      }
      await routes.get(path)({ method, headers, body }, response)
      return { ...response, body: response.text === undefined ? undefined : JSON.parse(response.text) }
    },
    post(path, body, headers) {
      return this.request('POST', path, body, headers)
    },
    get(path) {
      return this.request('GET', path)
    },
  }
}

function fakeArchiveService() {
  const calls = { delete: [], unarchive: [] }
  return {
    calls,
    persistence: {},
    async list() {
      return {
        sessions: [{
          id: 'a',
          title: 'Old work',
          createdAt: null,
          workspaceId: 'workspace-a',
          workspaceName: 'Archive project',
          archived: true,
          path: '/must-not-leak',
          content: 'must-not-leak',
        }],
      }
    },
    async delete(ids) {
      calls.delete.push(ids)
      return { succeeded: ids, pending: [], failed: [] }
    },
    async unarchive(ids) {
      calls.unarchive.push(ids)
    },
  }
}

async function waitForMissing(path) {
  const deadline = Date.now() + 1_000
  while (Date.now() < deadline) {
    try {
      await access(path)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Snapshot directory cleanup timed out.')
}

test('rejects an unguarded delete and forwards a guarded delete', async () => {
  const app = fakeRouter()
  const service = fakeArchiveService()
  registerRoutes(app, service)

  assert.equal((await app.post(`${prefix}/delete`, { sessionIds: ['a'] })).status, 403)
  assert.equal(
    (await app.post(`${prefix}/delete`, { sessionIds: ['a'] }, { 'x-dsh-archive-manager': '1' })).status,
    200,
  )
  assert.deepEqual(service.calls.delete, [['a']])
})

test('projects only public archive state', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService())

  assert.deepEqual((await app.get(`${prefix}/state`)).body, {
    sessions: [{
      id: 'a',
      title: 'Old work',
      createdAt: null,
      workspaceId: 'workspace-a',
      workspaceName: 'Archive project',
      archived: true,
    }],
  })
})

test('returns a typed stale-selection error rather than an internal error', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService())

  const response = await app.post(
    `${prefix}/delete`,
    { sessionIds: ['missing'] },
    { 'x-dsh-archive-manager': '1' },
  )
  assert.equal(response.status, 404)
  assert.equal(response.body.error.code, 'SESSION_NOT_ARCHIVED')
})

test('preflights an oversized export before ZIP headers are written', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream() {
      throw new ArchiveManagerError('EXPORT_TOO_LARGE', '/private/artifact is oversized')
    },
  })

  const response = await app.post(
    `${prefix}/export`,
    { sessionIds: ['a'] },
    { 'x-dsh-archive-manager': '1' },
  )
  assert.equal(response.status, 413)
  assert.match(response.headers['content-type'], /^application\/json/)
  assert.equal(response.headers['content-disposition'], undefined)
  assert.equal(response.body.error.code, 'EXPORT_TOO_LARGE')
})

test('surfaces a safe retryable cleanup failure before ZIP headers are written', async () => {
  const app = fakeRouter()
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream() {
      throw new ArchiveManagerError('EXPORT_CLEANUP_FAILED', '/private/snapshot retained')
    },
  })

  const response = await app.post(
    `${prefix}/export`,
    { sessionIds: ['a'] },
    { 'x-dsh-archive-manager': '1' },
  )
  assert.equal(response.status, 503)
  assert.equal(response.body.error.code, 'EXPORT_CLEANUP_FAILED')
  assert.equal(response.body.error.message, 'The temporary export snapshot could not be cleaned up safely.')
})

test('guards, bounds, and validates export requests before invoking the exporter', async () => {
  const app = fakeRouter()
  let exports = 0
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream() {
      exports += 1
      throw new ArchiveManagerError('EXPORT_TOO_LARGE', 'test')
    },
  })

  assert.equal((await app.post(`${prefix}/export`, { sessionIds: ['a'] })).status, 403)
  assert.equal((await app.post(
    `${prefix}/export`,
    { sessionIds: ['../victim'] },
    { 'x-dsh-archive-manager': '1' },
  )).status, 400)
  assert.equal((await app.post(
    `${prefix}/export`,
    { sessionIds: Array.from({ length: 201 }, (_, index) => `s${index}`) },
    { 'x-dsh-archive-manager': '1' },
  )).status, 400)
  assert.equal((await app.post(
    `${prefix}/export`,
    { sessionIds: ['a'], filler: 'x'.repeat(64 * 1024) },
    { 'x-dsh-archive-manager': '1' },
  )).status, 400)
  assert.equal(exports, 0)
})

test('propagates request aborts and response closes to the export stream', async () => {
  const app = fakeRouter()
  const stream = new PassThrough()
  let destroys = 0
  const destroy = stream.destroy.bind(stream)
  stream.destroy = (...args) => {
    destroys += 1
    return destroy(...args)
  }
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream() {
      return { stream, filename: 'archive.zip' }
    },
  })
  const request = Object.assign(new EventEmitter(), {
    method: 'POST',
    headers: { 'x-dsh-archive-manager': '1' },
    body: { sessionIds: ['a'] },
  })
  const response = new PassThrough()
  response.writeHead = () => {}

  await app.handler(`${prefix}/export`)(request, response)
  request.emit('aborted')
  response.emit('close')

  assert.equal(destroys, 1)
})

test('does not start export preflight when the request is already aborted', async () => {
  const app = fakeRouter()
  let preflights = 0
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream() {
      preflights += 1
      throw new Error('preflight must not start')
    },
  })
  const request = Object.assign(new EventEmitter(), {
    method: 'POST',
    headers: { 'x-dsh-archive-manager': '1' },
    body: { sessionIds: ['a'] },
    aborted: true,
  })
  const response = Object.assign(new EventEmitter(), {
    writeHeads: 0,
    writeHead() { this.writeHeads += 1 },
    end() {},
  })

  await app.handler(`${prefix}/export`)(request, response)

  assert.equal(preflights, 0)
  assert.equal(response.writeHeads, 0)
})

test('does not start export preflight when the response is already closed or destroyed', async () => {
  for (const state of [{ closed: true }, { destroyed: true }]) {
    const app = fakeRouter()
    let preflights = 0
    registerRoutes(app, fakeArchiveService(), {
      async createExportStream() {
        preflights += 1
        throw new Error('preflight must not start')
      },
    })
    const request = Object.assign(new EventEmitter(), {
      method: 'POST',
      headers: { 'x-dsh-archive-manager': '1' },
      body: { sessionIds: ['a'] },
      aborted: false,
    })
    const response = Object.assign(new EventEmitter(), {
      ...state,
      writeHeads: 0,
      writeHead() { this.writeHeads += 1 },
      end() {},
    })

    await app.handler(`${prefix}/export`)(request, response)

    assert.equal(preflights, 0)
    assert.equal(response.writeHeads, 0)
  }
})

test('response close during export preflight cancels without writing headers', async () => {
  const app = fakeRouter()
  let preflightStarted
  const started = new Promise((resolve) => { preflightStarted = resolve })
  let observedSignal
  registerRoutes(app, fakeArchiveService(), {
    async createExportStream(_records, _persistence, { signal }) {
      observedSignal = signal
      preflightStarted()
      await new Promise((_, reject) => signal.addEventListener('abort', () => {
        reject(new ArchiveManagerError('EXPORT_ABORTED', 'closed'))
      }, { once: true }))
    },
  })
  const request = Object.assign(new EventEmitter(), {
    method: 'POST',
    headers: { 'x-dsh-archive-manager': '1' },
    body: { sessionIds: ['a'] },
    aborted: false,
  })
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writeHeads: 0,
    writeHead() { this.writeHeads += 1 },
    end() {},
  })

  const pending = app.handler(`${prefix}/export`)(request, response)
  await started
  response.emit('close')
  await pending

  assert.equal(observedSignal.aborted, true)
  assert.equal(response.writeHeads, 0)
})

test('aborts pending preflight before headers, stream construction, or snapshot retention', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-route-abort-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const app = fakeRouter()
  const service = fakeArchiveService()
  let rawReadStarted
  const started = new Promise((resolve) => { rawReadStarted = resolve })
  let snapshotDirectory
  let streamConstructed = false
  service.persistence = {
    supportsRawArtifacts: true,
    async list() { return [{ id: 'a' }] },
    async readRaw() {
      rawReadStarted()
      return new Promise(() => {})
    },
  }
  registerRoutes(app, service, {
    async createExportStream(records, persistence, options) {
      const result = await createRealExportStream(records, persistence, {
        ...options,
        temporaryDirectory: root,
        onSnapshotDirectory: (directory) => { snapshotDirectory = directory },
      })
      streamConstructed = true
      return result
    },
  })
  const request = Object.assign(new EventEmitter(), {
    method: 'POST',
    headers: { 'x-dsh-archive-manager': '1' },
    body: { sessionIds: ['a'] },
    aborted: false,
  })
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writeHeads: 0,
    writeHead() { this.writeHeads += 1 },
    end() {},
  })

  const pending = app.handler(`${prefix}/export`)(request, response)
  await started
  request.aborted = true
  request.emit('aborted')
  let timeout
  try {
    await Promise.race([
      pending,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('preflight did not cancel')), 100) }),
    ])
  } finally {
    clearTimeout(timeout)
  }

  assert.equal(response.writeHeads, 0)
  assert.equal(streamConstructed, false)
  await waitForMissing(snapshotDirectory)
})

test('waits for all host services and a configured managed session root', () => {
  const routes = []
  const listeners = new Map()
  const services = new Map()
  let effects = 0
  const ctx = {
    get(key) {
      return services.get(key)
    },
    on(event, listener) {
      listeners.set(event, listener)
    },
    effect(register) {
      effects += 1
      register()
    },
  }
  apply(ctx, { managedSessionRoot: '/configured/sessions', dataDirectory: '/configured/data' })
  assert.equal(routes.length, 0)

  services.set('webServer', { register(route) { routes.push(route) } })
  listeners.get('internal/service')('webServer')
  services.set('workspaceRegistry', {
    state: { archivedSessionIds: [] },
    async setState() {},
  })
  listeners.get('internal/service')('workspaceRegistry')
  services.set('sessionPersistence', {
    async list() { return [] },
    async locate() {},
    async inspect() {},
  })
  listeners.get('internal/service')('sessionPersistence')

  assert.equal(routes.length, 4)
  assert.equal(effects, 4)
})

test('derives rc.8 storage from the persistence root and DSH_HOME when config is omitted', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-host-root-'))
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-host-home-'))
  const sessionDirectory = join(root, '--project--', 'a')
  const artifact = join(sessionDirectory, 'session.jsonl.zstd')
  await mkdir(sessionDirectory, { recursive: true })
  await writeFile(artifact, '{}')
  t.after(() => rm(root, { recursive: true, force: true }))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const priorDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  t.after(() => {
    if (priorDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = priorDshHome
  })

  const routes = new Map()
  const workspaceRegistry = {
    state: { archivedSessionIds: ['a'] },
    async setState(state) { this.state = state },
    list() { return [] },
  }
  const services = new Map([
    ['webServer', { register(route) { routes.set(route.path, route.handler) } }],
    ['workspaceRegistry', workspaceRegistry],
    ['sessionPersistence', {
      root,
      async list() { return [{ id: 'a', cwd: '/project' }] },
      async locate() { return { kind: 'jsonl', path: artifact } },
      async inspect() {},
    }],
    ['sessions', { get() { return undefined } }],
    ['agents', { get() { return undefined } }],
  ])
  const ctx = {
    get(key) { return services.get(key) },
    on() {},
  }

  apply(ctx)
  const response = {
    writeHead(status) { this.status = status },
    end(body) { this.body = JSON.parse(body) },
  }
  await routes.get(`${prefix}/delete`)({
    method: 'POST',
    headers: { 'x-dsh-archive-manager': '1' },
    body: { sessionIds: ['a'] },
  }, response)

  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { succeeded: ['a'], pending: [], failed: [] })
  await assert.rejects(access(sessionDirectory))
  assert.deepEqual(JSON.parse(await readFile(join(
    dshHome,
    'plugin-data',
    'dsh-archive-manager',
    'pending-deletions.json',
  ), 'utf8')), { version: 3, records: [] })
})

test('expands a literal ~/ DSH_HOME to one stable plugin-data root across cwd changes', async (t) => {
  const expectedHome = await mkdtemp(join(homedir(), '.dsh-archive-manager-tilde-'))
  const workRoot = await mkdtemp(join(tmpdir(), 'dsh-archive-manager-cwd-'))
  const managedRoot = join(workRoot, 'sessions')
  const cwdA = join(workRoot, 'cwd-a')
  const cwdB = join(workRoot, 'cwd-b')
  await Promise.all([
    mkdir(managedRoot),
    mkdir(cwdA),
    mkdir(cwdB),
  ])
  t.after(() => rm(expectedHome, { recursive: true, force: true }))
  t.after(() => rm(workRoot, { recursive: true, force: true }))
  const originalCwd = process.cwd()
  const priorDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = `~/${basename(expectedHome)}`

  async function leavePending(id, archivedSessionIds) {
    const routes = new Map()
    const services = new Map([
      ['webServer', { register(route) { routes.set(route.path, route.handler) } }],
      ['workspaceRegistry', {
        state: { archivedSessionIds },
        async setState(state) { this.state = state },
        list() { return [] },
      }],
      ['sessionPersistence', {
        root: managedRoot,
        async list() { return [] },
        async locate() {},
        async inspect() {},
      }],
      ['sessions', { get() { return undefined } }],
      ['agents', { get() { return undefined } }],
    ])
    apply({
      get(key) { return services.get(key) },
      on() {},
    })
    const response = {
      writeHead(status) { this.status = status },
      end(body) { this.body = JSON.parse(body) },
    }
    await routes.get(`${prefix}/delete`)({
      method: 'POST',
      headers: { 'x-dsh-archive-manager': '1' },
      body: { sessionIds: [id] },
    }, response)
    assert.equal(response.status, 200)
    assert.deepEqual(response.body.pending, [id])
  }

  try {
    process.chdir(cwdA)
    await leavePending('a', ['a'])
    process.chdir(cwdB)
    await leavePending('b', ['a', 'b'])
  } finally {
    process.chdir(originalCwd)
    if (priorDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = priorDshHome
  }

  assert.deepEqual(JSON.parse(await readFile(join(
    expectedHome,
    'plugin-data',
    'dsh-archive-manager',
    'pending-deletions.json',
  ), 'utf8')), {
    version: 3,
    records: [
      { id: 'a', phase: 'prepared' },
      { id: 'b', phase: 'prepared' },
    ],
  })
})

test('does not register routes for relative or empty host storage configuration', () => {
  const routes = []
  const ctx = {
    get(key) {
      if (key === 'webServer') return { register(route) { routes.push(route) } }
      if (key === 'workspaceRegistry') return { state: { archivedSessionIds: [] }, async setState() {} }
      if (key === 'sessionPersistence') return {
        root: '/backend/sessions', async list() { return [] }, async locate() {}, async inspect() {},
      }
      return undefined
    },
    on() {},
  }
  apply(ctx, { managedSessionRoot: 'relative/sessions', dataDirectory: '/configured/data' })
  apply(ctx, { managedSessionRoot: '/configured/sessions', dataDirectory: '' })

  assert.equal(routes.length, 0)
})
