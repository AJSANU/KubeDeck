import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const entry = join(root, 'dist/server.mjs')
const loopback = '127.0.0.1'
const kubectl = (process.env.PATH || '')
  .split(delimiter)
  .filter(Boolean)
  .map((dir) => join(dir, process.platform === 'win32' ? 'kubectl.exe' : 'kubectl'))
  .find((path) => {
    try {
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
const skip =
  !existsSync(entry) || !existsSync(join(root, 'dist/web/index.html'))
    ? 'Build KubeDeck first to run the HTTP integration test.'
    : !kubectl
      ? 'kubectl is required for the offline HTTP integration test.'
      : false

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, loopback, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const info = server.address()
  assert.ok(info && typeof info === 'object')
  return info.port
}
async function close(server: Server) {
  if (!server.listening) return
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), 3000)
    child.once('close', () => {
      clearTimeout(force)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

// Inspect only project-owned files, never symlinks or dependency trees. The unique
// marker catches a copy even if a file has been renamed or converted to YAML.
async function checkForCopies(dir: string, marker: string) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isSymbolicLink() || ['node_modules', '.git'].includes(item.name)) continue
    const file = join(dir, item.name)
    if (item.isDirectory()) await checkForCopies(file, marker)
    else if (item.isFile() && (await stat(file)).size < 8 * 1024 * 1024) {
      assert.equal(
        (await readFile(file)).includes(marker),
        false,
        'Fixture credentials copied into ' + item.name,
      )
    }
  }
}

test(
  'local HTTP session uses only the selected mock context, with redaction and read-only guards',
  {
    skip,
    timeout: 45_000,
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kubedeck-offline-'))
    const servers: Server[] = []
    const children = new Set<ChildProcess>()
    t.after(async () => {
      await Promise.all([...children].map(stop))
      await Promise.all(servers.map(close))
      await rm(home, { recursive: true, force: true })
    })
    const marker = 'mock-only-' + randomUUID()
    const secret = Buffer.from(marker).toString('base64')
    const requests: string[] = []
    const namespace = 'fixture'
    async function mockCluster(label: string) {
      const server = createServer((req, res) => {
        const path = new URL(req.url!, 'http://127.0.0.1').pathname
        requests.push([label, req.method, path].join(' '))
        const send = (obj: object, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(obj))
        }
        if (req.method !== 'GET') return send({ message: 'Read-only mock' }, 405)
        if (path === '/version') return send({ major: '1', minor: '32', gitVersion: 'v1.32.0-' + label })
        if (path === '/api/v1/namespaces')
          return send({ apiVersion: 'v1', kind: 'NamespaceList', items: [{ metadata: { name: namespace } }] })
        if (path === '/api/v1/namespaces/fixture/pods')
          return send({
            apiVersion: 'v1',
            kind: 'PodList',
            items: [
              {
                metadata: { name: label + '-api', namespace, managedFields: [{ manager: marker }] },
                spec: { containers: [{ name: 'api', env: [{ name: 'TEST_ONLY', value: marker }] }] },
                status: { phase: 'Running' },
              },
            ],
          })
        if (path === '/api/v1/namespaces/fixture/secrets')
          return send({
            apiVersion: 'v1',
            kind: 'SecretList',
            items: [
              {
                metadata: { name: 'fixture-keys', namespace, annotations: { private: marker } },
                data: { key: secret },
                stringData: { raw: marker },
              },
            ],
          })
        return send(
          { kind: 'Status', status: 'Failure', reason: 'NotFound', message: 'Unexpected mock path' },
          404,
        )
      })
      servers.push(server)
      return 'http://' + loopback + ':' + (await listen(server))
    }
    const [oke, omk] = await Promise.all([mockCluster('oke'), mockCluster('omk')])
    const file = join(home, '.kube', 'config')
    await mkdir(dirname(file))
    const config = JSON.stringify({
      apiVersion: 'v1',
      kind: 'Config',
      'current-context': 'unrelated',
      clusters: [
        { name: 'first', cluster: { server: oke } },
        { name: 'second', cluster: { server: omk } },
      ],
      users: [{ name: 'fake', user: { token: marker } }],
      contexts: [
        { name: 'biometric-oke-test', context: { cluster: 'first', user: 'fake', namespace } },
        { name: 'bio-omk-test', context: { cluster: 'second', user: 'fake', namespace } },
        { name: 'unrelated', context: { cluster: 'first', user: 'fake', namespace } },
      ],
    })
    await writeFile(file, config, { mode: 0o600 })

    async function start(extra: string[] = []) {
      const reservation = createServer()
      const port = await listen(reservation)
      await close(reservation)
      const origin = 'http://' + loopback + ':' + port
      // Deliberately no inherited credentials, proxies, tunnel map or user kubeconfig.
      const child = spawn(
        process.execPath,
        [entry, 'connect', '--no-open', '--no-probe', '--port', String(port), ...extra],
        {
          cwd: root,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            PATH: dirname(kubectl!),
            HOME: home,
            USERPROFILE: home,
            TMPDIR: home,
            TEMP: home,
            TMP: home,
            KUBECONFIG: file,
            NO_PROXY: '127.0.0.1,localhost',
            SystemRoot: process.env.SystemRoot,
          },
        },
      )
      children.add(child)
      let output = ''
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Local server did not start.')), 10_000)
        child.once('error', (err) => {
          clearTimeout(timeout)
          reject(err)
        })
        child.once('close', () => {
          children.delete(child)
          clearTimeout(timeout)
          reject(new Error('Server exited before readiness.'))
        })
        child.stderr.on('data', (data) => {
          output += data
        })
        child.stdout.on('data', (data) => {
          output += data
          if (output.includes(origin)) {
            clearTimeout(timeout)
            resolve()
          }
        })
      })
      const page = await fetch(origin, { signal: AbortSignal.timeout(5000), redirect: 'error' })
      assert.equal(page.status, 200)
      assert.equal(page.headers.get('cache-control'), 'no-store')
      const html = await page.text()
      const session = html.match(
        /<meta\b[^>]*name=["']local-session["'][^>]*content=["']([a-f0-9]{64})["']/i,
      )?.[1]
      assert.ok(session, 'Expected a fresh local session in the HTML meta tag')
      assert.ok(!html.includes(marker))
      async function post(
        action: string,
        id = '',
        params: object = {},
        headers: Record<string, string> = {},
        status = 200,
      ) {
        const response = await fetch(origin + '/api', {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          redirect: 'error',
          headers: { origin, 'x-kubedeck': session!, 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ action, id, params }),
        })
        const text = await response.text()
        assert.ok(
          !text.includes(marker) && !text.includes(secret) && !text.includes(home),
          'Sensitive data escaped the local broker',
        )
        assert.equal(response.status, status, action + ' response: ' + text.slice(0, 400))
        return JSON.parse(text)
      }
      return { child, post, session, output: () => output }
    }

    const app = await start()
    await app.post('catalog', '', {}, { origin: 'https://wrong-origin.invalid' }, 403)
    await app.post('catalog', '', {}, { 'x-kubedeck': 'bad-session' }, 403)
    const catalog = await app.post('catalog')
    assert.equal(catalog.allowWrites, false)
    assert.equal(catalog.clusters.length, 2)
    assert.deepEqual(catalog.clusters.map((c: any) => c.provider).sort(), ['OKE', 'OMK'])
    assert.equal(requests.length, 0, 'Discovery must not contact a cluster with --no-probe')
    for (const cluster of catalog.clusters) {
      const label = cluster.provider.toLowerCase()
      assert.equal(cluster.connection, 'loopback')
      const connected = await app.post('connect', cluster.id)
      assert.equal(connected.status, 'connected', connected.error)
      assert.equal(connected.version, 'v1.32.0-' + label)
      const namespaces = await app.post('list', cluster.id, { resource: 'namespaces' })
      assert.equal(namespaces.items[0].metadata.name, namespace)
      const pods = await app.post('list', cluster.id, { resource: 'pods', namespace })
      assert.equal(pods.items[0].metadata.name, label + '-api')
      assert.equal(pods.items[0].spec.containers[0].env[0].value, '[REDACTED]')
      assert.equal(pods.items[0].metadata.managedFields, undefined)
      const secrets = await app.post('list', cluster.id, { resource: 'secrets', namespace })
      assert.equal(secrets.items[0].data.key, '[REDACTED]')
      const before: number = requests.length
      const blocked = await app.post(
        'delete',
        cluster.id,
        {
          name: label + '-api',
          confirm: label + '-api',
          resource: 'pods',
          namespace,
        },
        {},
        400,
      )
      assert.match(blocked.error, /disabled|read.only/i)
      assert.equal(requests.length, before)
      assert.ok(requests.includes(label + ' GET /api/v1/namespaces/fixture/pods'))
    }
    assert.ok(requests.every((path) => path.includes(' GET ')))
    // Add a second file called config by path. No file bytes cross the HTTP boundary.
    const extraFile = join(home, 'extra', 'config')
    await mkdir(dirname(extraFile))
    const secondConfig = JSON.parse(config)
    secondConfig.contexts = [
      { name: 'extra-a', context: { cluster: 'first', user: 'fake', namespace } },
      { name: 'extra-b', context: { cluster: 'second', user: 'fake', namespace } },
    ]
    secondConfig['current-context'] = 'extra-a'
    await writeFile(extraFile, JSON.stringify(secondConfig), { mode: 0o600 })
    const imported = await app.post('addPath', '', { path: extraFile })
    assert.equal(imported.added, 2)
    assert.equal(imported.clusters.length, 4)
    assert(!imported.clusters.some((c: any) => c.context === 'unrelated'))
    assert(imported.clusters.every((c: any) => c.multiContext))
    assert.equal((await app.post('addPath', '', { path: extraFile })).added, 0)
    assert.equal((await app.post('rescan')).clusters.length, 4)
    assert.equal(
      (await app.post('connect', imported.clusters.find((c: any) => c.context === 'extra-b').id)).version,
      'v1.32.0-omk',
    )
    assert.equal(await readFile(extraFile, 'utf8'), JSON.stringify(secondConfig))
    await stop(app.child)
    assert.ok(!app.output().includes(marker))
    const all = await start(['--all-contexts'])
    assert.notEqual(all.session, app.session)
    await all.post('catalog', '', {}, { 'x-kubedeck': app.session }, 403)
    const unfiltered = await all.post('catalog')
    assert.equal(unfiltered.clusters.length, 3)
    assert.ok(unfiltered.clusters.some((c: any) => c.context === 'unrelated'))
    await stop(all.child)
    assert.equal(await readFile(file, 'utf8'), config)
    await checkForCopies(root, marker)
  },
)
