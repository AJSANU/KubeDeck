import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeAlias } from './nodeAccess'

test('node SSH mappings come only from an explicit, trusted context and node pair', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kubedeck-node-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'mapping.json')
  const read = (context = 'beta', node = 'worker') => nodeAlias(context, node, file)
  assert.equal(await read(), undefined)
  await assert.rejects(nodeAlias('beta', 'worker', 'relative.json'), /absolute/)
  await writeFile(file, JSON.stringify({ beta: { worker: 'beta-app_1' }, prod: { worker: 'prod-app_2' } }), {
    mode: 0o600,
  })
  assert.equal(await read(), 'beta-app_1')
  assert.equal(await read('prod'), 'prod-app_2')
  assert.equal(await read('unknown'), undefined)
  assert.equal(await read('beta', 'constructor'), undefined)
  assert.equal(await read('toString'), undefined)
  const link = join(root, 'link.json')
  await symlink(file, link)
  await assert.rejects(nodeAlias('beta', 'worker', link), /mapping/)
  await chmod(file, 0o666)
  await assert.rejects(read(), /write access/)
  await chmod(file, 0o600)
  for (const bad of [
    '-evil',
    'user@host',
    'host:22',
    'alias?cmd=foo',
    'ssh://host',
    'a/b',
    '$(cmd)',
    'alias\n',
    'a b',
    'alias#fragment',
    null,
    42,
    {},
  ]) {
    await writeFile(file, JSON.stringify({ beta: { worker: bad } }))
    await assert.rejects(read(), /Invalid SSH alias/)
  }
  for (const invalid of ['{', '[]', '{"beta":"foo"}', 'x'.repeat(256 * 1024 + 1)]) {
    await writeFile(file, invalid)
    await assert.rejects(read(), /mapping/)
  }
})
