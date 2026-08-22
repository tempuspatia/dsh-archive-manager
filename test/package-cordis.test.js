import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('bundle installs one host row and leaves browser loading to dsh.client', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const patch = await readFile(new URL('../cordis.yml', import.meta.url), 'utf8')

  assert.deepEqual(patch.trim().split('\n').map((line) => line.trim()), [
    '- insert:',
    '- id: dsh-archive-manager',
    'name: dsh-archive-manager',
  ])
  assert.equal(manifest.dsh.bundle.patch, './cordis.yml')
  assert.deepEqual(manifest.dsh.client, {
    inject: ['@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-client-locale'],
    platform: 'web',
    immediately: true,
  })
})
