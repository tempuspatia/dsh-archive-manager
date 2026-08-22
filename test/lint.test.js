import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import test from 'node:test'

const execute = promisify(execFile)

test('node syntax checking fails for a later nonexistent lib module', async () => {
  await assert.rejects(
    execute(process.execPath, ['--check', 'lib/this-module-must-not-exist.js']),
    (error) => error.code !== 0,
  )
})
