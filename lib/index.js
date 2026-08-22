import { createPendingStore } from './pending-store.js'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { ArchiveService } from './archive-service.js'
import { ArchiveManagerError, requireGuard, requireSessionIds, toPublicError } from './contracts.js'
import { createExportStream, MAX_EXPORT_SESSIONS } from './export-zip.js'

const ROUTE_PREFIX = '/plugins/dsh-archive-manager'
const MAX_BODY_BYTES = 64 * 1024

function sendJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

function publicSessions(sessions) {
  return sessions.map(({ id, title, createdAt, workspaceId, workspaceName, archived }) => ({
    id,
    title,
    createdAt,
    workspaceId,
    workspaceName,
    archived: archived === true,
  }))
}

async function readJsonBody(request) {
  if (request.body !== undefined) {
    if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)
      || Buffer.byteLength(JSON.stringify(request.body), 'utf8') > MAX_BODY_BYTES) {
      throw new TypeError('The request body is invalid.')
    }
    return request.body
  }
  if (typeof request.on !== 'function') throw new TypeError('The request body is invalid.')

  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let complete = false
    const fail = (error) => {
      if (complete) return
      complete = true
      reject(error)
    }
    request.on('data', (chunk) => {
      if (complete) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.byteLength
      if (size > MAX_BODY_BYTES) {
        fail(new TypeError('The request body is too large.'))
        request.destroy?.()
        return
      }
      chunks.push(bytes)
    })
    request.on('end', () => {
      if (complete) return
      complete = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        const body = JSON.parse(text)
        if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new TypeError()
        resolve(body)
      } catch {
        reject(new TypeError('The request body is invalid.'))
      }
    })
    request.on('error', fail)
  })
}

function responseStatus(error) {
  if (error?.code === 'MUTATION_GUARD_REQUIRED') return 403
  if (error?.code === 'SESSION_NOT_ARCHIVED') return 404
  if (error?.code === 'EXPORT_TOO_LARGE') return 413
  if (error?.code === 'EXPORT_UNAVAILABLE') return 503
  if (error?.code === 'EXPORT_CLEANUP_FAILED') return 503
  if (error?.code === 'INVALID_SESSION_IDS' || error instanceof SyntaxError || error instanceof TypeError) return 400
  return 500
}

function sendPublicError(response, error) {
  sendJson(response, responseStatus(error), { error: toPublicError(error) })
}

function post(handler) {
  return async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'POST is required.' } })
      return
    }
    try {
      requireGuard(request.headers)
      await handler(request, response)
    } catch (error) {
      sendPublicError(response, error)
    }
  }
}

async function selectedArchivedRecords(archiveService, value, maximum) {
  const ids = requireSessionIds(value, { maximum })
  const { sessions } = await archiveService.list()
  const records = new Map(publicSessions(sessions).map((record) => [record.id, record]))
  if (ids.some((id) => records.get(id)?.archived !== true)) {
    throw new ArchiveManagerError(
      'SESSION_NOT_ARCHIVED',
      'Every selected session must still be archived.',
    )
  }
  return ids.map((id) => records.get(id))
}

async function currentArchiveMembership(archiveService, ids) {
  const { sessions } = await archiveService.list()
  const current = new Map(publicSessions(sessions).map((record) => [record.id, record]))
  return ids.every((id) => current.get(id)?.archived === true)
}

function contentDisposition(filename) {
  return `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')}"`
}

/** Register the public host API against the DSH Web server. */
export function registerRoutes(webServer, archiveService, {
  createExportStream: createExport = createExportStream,
} = {}) {
  const register = (path, handler) => webServer.register({ kind: 'exact', path, handler })

  register(`${ROUTE_PREFIX}/state`, async (request, response) => {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'GET is required.' } })
      return
    }
    try {
      const { sessions } = await archiveService.list()
      sendJson(response, 200, { sessions: publicSessions(sessions) })
    } catch (error) {
      sendPublicError(response, error)
    }
  })

  register(`${ROUTE_PREFIX}/unarchive`, post(async (request, response) => {
    const body = await readJsonBody(request)
    const records = await selectedArchivedRecords(archiveService, body.sessionIds, 500)
    await archiveService.unarchive(records.map((record) => record.id))
    sendJson(response, 200, { ok: true, sessionIds: records.map((record) => record.id) })
  }))

  register(`${ROUTE_PREFIX}/delete`, post(async (request, response) => {
    const body = await readJsonBody(request)
    const records = await selectedArchivedRecords(archiveService, body.sessionIds, 500)
    sendJson(response, 200, await archiveService.delete(records.map((record) => record.id)))
  }))

  register(`${ROUTE_PREFIX}/export`, post(async (request, response) => {
    const body = await readJsonBody(request)
    const records = await selectedArchivedRecords(archiveService, body.sessionIds, MAX_EXPORT_SESSIONS)
    const controller = new AbortController()
    let aborted = false
    const abort = () => {
      if (aborted) return
      aborted = true
      controller.abort()
    }
    const releaseAbortListeners = () => {
      request.off?.('aborted', abort)
      response.off?.('close', abort)
    }
    request.once?.('aborted', abort)
    response.once?.('close', abort)
    if (request.aborted === true || response.closed === true
      || response.destroyed === true || response.writableEnded === true) abort()
    if (controller.signal.aborted) {
      releaseAbortListeners()
      return
    }

    let exportResult
    try {
      exportResult = await createExport(records, archiveService.persistence, {
        isArchived: (ids) => currentArchiveMembership(archiveService, ids),
        signal: controller.signal,
        onCleanupError: () => console.error(
          'DSH Archive Manager could not clean up an export snapshot after three attempts.',
        ),
      })
    } catch (error) {
      releaseAbortListeners()
      if (controller.signal.aborted) return
      throw error
    }
    const { stream, filename } = exportResult
    if (controller.signal.aborted) {
      releaseAbortListeners()
      stream.destroy()
      return
    }
    response.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': contentDisposition(filename),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    stream.once('error', () => response.destroy?.())
    const destroyStream = () => {
      abort()
      if (!stream.destroyed) stream.destroy()
    }
    request.off?.('aborted', abort)
    response.off?.('close', abort)
    request.once?.('aborted', destroyStream)
    response.once?.('close', destroyStream)
    stream.once('close', () => {
      request.off?.('aborted', destroyStream)
      response.off?.('close', destroyStream)
    })
    stream.pipe(response)
  }))
}

/**
 * Attach only after the three rc.8 host services are available. Explicit
 * storage configuration wins; otherwise the persistence backend and DSH home
 * provide the two managed roots.
 */
export function apply(ctx, config = {}) {
  let registered = false
  const mount = () => {
    if (registered) return
    const webServer = ctx.get?.('webServer') ?? ctx.get?.('httpServer')
    const workspaceRegistry = ctx.get?.('workspaceRegistry') ?? ctx.get?.('workspace')
    const sessionPersistence = ctx.get?.('sessionPersistence')
    if (webServer === undefined || workspaceRegistry === undefined || sessionPersistence === undefined) return
    const managedSessionRoot = configuredAbsolutePath(
      config,
      'managedSessionRoot',
      sessionPersistence.root,
    )
    const dataDirectory = configuredAbsolutePath(
      config,
      'dataDirectory',
      join(resolveDshHome(), 'plugin-data', 'dsh-archive-manager'),
    )
    if (managedSessionRoot === undefined || dataDirectory === undefined) return

    const runtime = {
      workspaceRegistry,
      sessionPersistence,
      managedSessionRoot,
      get: (key) => ctx.get?.(key),
    }
    const archiveService = new ArchiveService(
      runtime,
      createPendingStore({ dataDirectory }),
    )
    registered = true
    registerRoutes({
      register(route) {
        if (typeof ctx.effect === 'function') return ctx.effect(() => webServer.register(route))
        return webServer.register(route)
      },
    }, archiveService)
    void archiveService.sweepPending().catch(() => {})
  }
  mount()
  ctx.on?.('internal/service', (serviceName) => {
    if (serviceName === 'webServer' || serviceName === 'httpServer'
      || serviceName === 'workspaceRegistry' || serviceName === 'workspace'
      || serviceName === 'sessionPersistence') mount()
  })
}

function isConfiguredAbsolutePath(value) {
  return typeof value === 'string' && value.trim().length > 0 && isAbsolute(value)
}

function configuredAbsolutePath(config, key, fallback) {
  const value = Object.hasOwn(config ?? {}, key) ? config[key] : fallback
  return isConfiguredAbsolutePath(value) ? value : undefined
}

function resolveDshHome() {
  const configured = process.env.DSH_HOME
  return resolve(expandHomePath(configured !== undefined && configured.trim().length > 0
    ? configured
    : join(homedir(), '.dsh')))
}

function expandHomePath(path) {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}
