export class ArchiveManagerError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ArchiveManagerError'
    this.code = code
  }
}

export function isOpaqueSessionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)
}

export function requireSessionIds(value, { maximum = 500 } = {}) {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximum) {
    throw new ArchiveManagerError(
      'INVALID_SESSION_IDS',
      `Select between 1 and ${maximum} archived sessions.`,
    )
  }

  const ids = [...new Set(value)]
  if (ids.some((id) => !isOpaqueSessionId(id))) {
    throw new ArchiveManagerError(
      'INVALID_SESSION_IDS',
      'Each session ID must be an opaque identifier.',
    )
  }
  return ids
}

export function requireGuard(headers) {
  const guard = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'x-dsh-archive-manager',
  )?.[1]
  if (guard !== '1') {
    throw new ArchiveManagerError(
      'MUTATION_GUARD_REQUIRED',
      'The archive-manager mutation guard is required.',
    )
  }
}

export function toPublicError(error) {
  const messages = {
    INVALID_SESSION_IDS: 'Each session ID must be an opaque identifier.',
    MUTATION_GUARD_REQUIRED: 'The archive-manager mutation guard is required.',
    SESSION_NOT_ARCHIVED: 'Every selected session must still be archived.',
    EXPORT_TOO_LARGE: 'Selected archived artifacts exceed the 2 GiB export limit.',
    EXPORT_UNAVAILABLE: 'An archived session artifact could not be exported safely.',
    EXPORT_CLEANUP_FAILED: 'The temporary export snapshot could not be cleaned up safely.',
  }
  const code = error instanceof ArchiveManagerError && messages[error.code]
    ? error.code
    : 'INTERNAL_ERROR'
  return {
    code,
    message: messages[code] ?? 'Unexpected archive manager error.',
  }
}
