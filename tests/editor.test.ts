import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { EditorSession } from '../vscode/session'

// Use the same CommonJS catalog as the VS Code host and inspect selection without running helpers.
const { kubectlArgs } = createRequire(import.meta.url)('../server/connections.ts') as typeof import('../server/connections')

type Services = ConstructorParameters<typeof EditorSession>[0]
function fixture(t: TestContext, overrides: Partial<Services> = {}) {
  const session = new EditorSession({
    trusted: () => true,
    changed: () => {},
    pick: async () => undefined,
    openSsh: async () => assert.fail('Unexpected SSH launch'),
    confirm: async () => false,
    save: async () => false,
    ...overrides,
  })
  t.after(() => session.dispose())
  const send = (action: string, params: object = {}, id = '') =>
    session.request(JSON.stringify({ id, action, params }))
  return { session, send }
}

// Each file is isolated by node:test. Keep even accidental default discovery inside the fixture.
async function sandbox(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'kubedeck-editor-'))
  const previous = process.env
  process.env = {
    HOME: home,
    USERPROFILE: home,
    KUBEDECK_EDITOR: 'true',
    PATH: previous.PATH,
    SystemRoot: previous.SystemRoot,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    KUBECONFIG: join(home, 'unselected'),
    NO_PROXY: '127.0.0.1',
  }
  t.after(async () => {
    process.env = previous
    await rm(home, { recursive: true, force: true })
  })
  async function config(file: string, context: string, port = 1) {
    const path = join(home, file)
    await writeFile(
      path,
      JSON.stringify({
        apiVersion: 'v1',
        kind: 'Config',
        clusters: [{ name: 'local', cluster: { server: 'http://127.0.0.1:' + port } }],
        users: [{ name: 'fixture', user: { token: 'synthetic-editor-value' } }],
        contexts: [{ name: context, context: { cluster: 'local', user: 'fixture', namespace: 'demo' } }],
        'current-context': context,
      }),
      { mode: 0o600 },
    )
    return path
  }
  await mkdir(join(home, '.kube'))
  await config('.kube/config', 'default-context')
  await config('unselected', 'from-environment')
  return { home, config }
}

async function withHelper(file: string, command: string, insecure = false) {
  const doc = JSON.parse(await readFile(file, 'utf8'))
  doc.users[0].user = { exec: { command, args: ['private-argument'], env: [{ name: 'X', value: 'private-env' }] } }
  doc.clusters[0].cluster = { server: 'https://127.0.0.1:1', 'insecure-skip-tls-verify': insecure }
  await writeFile(file, JSON.stringify(doc))
  return realpath(file)
}

test('the native review approves only checked files in this tab, never arguments or write access', async (t) => {
  const { config } = await sandbox(t)
  const one = await withHelper(await config('one', 'first'), 'local-helper')
  const two = await withHelper(await config('two', 'second'), 'different-helper')
  let prompts = 0
  const pick = async () => [one, two]
  const { session, send } = fixture(t, {
    pick,
    reviewHelpers: async (items) => {
      prompts++
      assert.deepEqual(items, [
        { file: one, commands: ['local-helper'] },
        { file: two, commands: ['different-helper'] },
      ])
      return [one]
    },
  })
  const catalog = await send('pickConfigs', { approvedHelpers: [two] })
  assert.doesNotMatch(JSON.stringify(catalog), /private-argument|private-env|local-helper|different-helper/)
  const [first, second] = session.clusters
  assert.equal(session.writes, false)
  assert.equal(kubectlArgs(first.id)[1], one)
  assert.throws(() => kubectlArgs(second.id), /plugin blocked/)
  await send('rescan')
  assert.equal(prompts, 1)
  assert.equal(kubectlArgs(first.id)[1], one)
  await withHelper(one, 'changed-helper')
  assert.throws(() => kubectlArgs(first.id), /changed/)
  await send('rescan')
  assert.throws(() => kubectlArgs(first.id), /plugin blocked/)
  assert.equal(prompts, 1)
  session.dispose()
  await withHelper(one, 'local-helper')
  const reopened = fixture(t, { pick })
  await reopened.send('pickConfigs')
  assert.throws(() => kubectlArgs(first.id), /plugin blocked/)
})

test('changes during review invalidate approval and an explicit re-pick can authorize the new file', async (t) => {
  const { config } = await sandbox(t)
  const file = await withHelper(await config('one', 'first'), 'first-helper')
  let prompts = 0
  const { session, send } = fixture(t, {
    pick: async () => [file],
    reviewHelpers: async ([review]) => {
      prompts++
      if (prompts === 1) await withHelper(file, 'replacement-helper')
      else assert.deepEqual(review.commands, ['replacement-helper'])
      return [file]
    },
  })
  await send('pickConfigs')
  const id = session.clusters[0].id
  assert.throws(() => kubectlArgs(id), /plugin blocked/)
  await send('pickConfigs')
  assert.equal(kubectlArgs(id)[1], file)
  await send('pickConfigs')
  assert.equal(prompts, 2)
})

test('configured credential helper trust never bypasses certificate verification in the editor', async (t) => {
  const { config } = await sandbox(t)
  const file = await withHelper(await config('configured', 'test'), 'helper')
  process.env.KUBEDECK_TRUSTED_CONFIGS = file
  const { session, send } = fixture(t, {
    pick: async () => [file],
    reviewHelpers: async () => assert.fail('Unexpected helper review'),
  })
  await send('pickConfigs')
  const id = session.clusters[0].id
  assert.equal(kubectlArgs(id)[1], file)
  await withHelper(file, 'helper', true)
  await send('rescan')
  assert.throws(() => kubectlArgs(id), /disables certificate verification/)
})

test('closing the tab during helper review cancels the import', async (t) => {
  const { config } = await sandbox(t)
  const file = await withHelper(await config('one', 'first'), 'helper')
  const { session, send } = fixture(t, {
    pick: async () => [file],
    reviewHelpers: async () => {
      session.dispose()
      return [file]
    },
  })
  await assert.rejects(send('pickConfigs'))
  assert.equal(session.clusters.length, 0)
})

test('restricted editor never invokes the native picker or grants cluster access', async (t) => {
  const { session, send } = fixture(t, {
    trusted: () => false,
    pick: async () => assert.fail('Unexpected file picker'),
  })
  const catalog = (await send('catalog')) as { clusters: unknown[]; allowWrites: boolean }
  assert.deepEqual(catalog.clusters, [])
  assert.equal(catalog.allowWrites, false)
  for (const action of ['pickConfigs', 'rescan', 'connect', 'connectAll', 'console'])
    await assert.rejects(send(action), /restricted|trust/i)
  assert.throws(() => session.setWrites(true), /restricted|trust/i)
})

test('editor imports only user-selected files and resets access on rescan, import, and close', async (t) => {
  const { home, config } = await sandbox(t)
  const first = await config('one', 'first')
  const second = await config('two', 'second')
  let picked: string[] | undefined
  const { session, send } = fixture(t, { pick: async () => picked })
  assert.throws(() => session.setWrites(true))
  await assert.rejects(send('addPath', { path: first }))
  assert.equal(await send('pickConfigs', { path: first }), null)
  assert.equal(session.clusters.length, 0)
  picked = [first]
  const catalog = await send('pickConfigs', { path: second })
  assert.doesNotMatch(JSON.stringify(catalog), /synthetic-editor-value/)
  assert.ok(!JSON.stringify(catalog).includes(home))
  assert.deepEqual(
    session.clusters.map((c) => c.context),
    ['first'],
  )
  const id = session.clusters[0].id
  const input = { resource: 'pods', namespace: 'demo', name: 'worker', confirm: 'worker', allowWrites: true }
  await assert.rejects(send('delete', input, id), /disabled|read.only/i)
  await assert.rejects(send('connect', {}, 'unknown'))
  session.setWrites(true)
  assert.equal(session.writes, true)
  await assert.rejects(send('console', { input: 'kubectl delete pod worker' }, id))
  await assert.rejects(send('delete', { ...input, confirm: 'different' }, id), /confirm/i)
  await send('rescan')
  assert.equal(session.writes, false)
  session.setWrites(true)
  picked = [second]
  await send('pickConfigs')
  assert.deepEqual(session.clusters.map((c) => c.context).sort(), ['first', 'second'])
  assert.equal(session.writes, false)
  session.setWrites(true)
  session.dispose()
  assert.equal(session.writes, false)
  assert.equal(session.clusters.length, 0)
  assert.ok(session.abort.signal.aborted)
  await assert.rejects(send('catalog'))
  await assert.rejects(send('connect', {}, id))
})

test('closing a tab while the picker is open cannot populate a later session', async (t) => {
  const { config } = await sandbox(t)
  const first = await config('selected', 'example')
  let finish!: (paths: string[]) => void
  const pending = new Promise<string[]>((resolve) => {
    finish = resolve
  })
  const { session, send } = fixture(t, { pick: () => pending })
  const loading = send('pickConfigs')
  session.dispose()
  finish([first])
  await assert.rejects(loading)
  assert.equal(session.clusters.length, 0)
})

test('editor accepts only safe export names and known confirmation dialogs', async (t) => {
  const exports: string[][] = []
  const { session, send } = fixture(t, {
    save: async (name, text) => {
      exports.push([name, text])
      return false
    },
    confirm: async (kind) => kind === 'discard',
  })
  assert.equal(await send('saveFile', { name: 'workloads.csv', text: 'pod,namespace' }), false)
  for (const name of ['../example.txt', 'folder/export.log', 'bad.exe', '.hidden.yaml', 'a\\b.json'])
    await assert.rejects(send('saveFile', { name, text: 'sample' }))
  assert.deepEqual(exports, [['workloads.csv', 'pod,namespace']])
  assert.equal(await send('confirm', { kind: 'discard' }), true)
  assert.equal(await send('confirm', { kind: 'replace' }), false)
  await assert.rejects(send('confirm', { kind: 'enableWrites' }))
  for (const invalid of [null, '{', '[]', JSON.stringify({ action: 'catalog', id: '', params: [] })])
    await assert.rejects(session.request(invalid))
})

test(
  'editor uses the selected context for kubectl and restricts the console to reads',
  { timeout: 20000 },
  async (t) => {
    const { config } = await sandbox(t)
    const requests: string[] = []
    const server = createServer((req, res) => {
      const path = req.url!.split('?')[0]
      requests.push(req.method + ' ' + path)
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET' && path === '/version')
        return res.end(JSON.stringify({ gitVersion: 'v1.32.0-sample' }))
      if (req.method === 'GET' && path === '/api/v1/namespaces/demo/pods')
        return res.end(
          JSON.stringify({
            apiVersion: 'v1',
            kind: 'PodList',
            items: [{ metadata: { name: 'worker', namespace: 'demo' } }],
          }),
        )
      res.writeHead(404).end('{}')
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const file = await config('selected', 'test-context', address.port)
    const { session, send } = fixture(t, { pick: async () => [file] })
    const catalog = (await send('pickConfigs')) as { kubectlAvailable: boolean }
    if (!catalog.kubectlAvailable) return t.skip('Install kubectl to run the loopback integration test.')
    assert.deepEqual(requests, [])
    const id = session.clusters[0].id
    const status = (await send('connect', {}, id)) as { status: string; version: string }
    assert.equal(status.status, 'connected')
    assert.equal(status.version, 'v1.32.0-sample')
    const data = (await send('console', { input: 'kubectl get pods', namespace: 'demo' }, id)) as {
      items: { metadata: { name: string } }[]
    }
    assert.equal(data.items[0].metadata.name, 'worker')
    await assert.rejects(send('console', { input: 'kubectl delete pods worker' }, id))
    assert.deepEqual(requests, ['GET /version', 'GET /api/v1/namespaces/demo/pods'])
  },
)
