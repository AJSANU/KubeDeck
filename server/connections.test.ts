import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createServer } from 'node:net'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { cleanup, clearLocalAlias, discover, kubectlArgs, prepare, tryLocalAlias } from './connections.js'

const savedEnv = { ...process.env }
let home: string
let kube: string

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'kubedeck-test-')))
  kube = join(home, '.kube')
  await mkdir(kube)
  process.env.HOME = home
  process.env.USERPROFILE = home
  delete process.env.KUBECONFIG
  delete process.env.KUBEDECK_TUNNELS
  delete process.env.KUBEDECK_TRUSTED_CONFIGS
})

afterEach(async () => {
  cleanup()
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
  Object.assign(process.env, savedEnv)
  await rm(home, { recursive: true, force: true })
})

function config(
  name: string,
  server = 'https://cluster.invalid',
  user: object = { token: 'private-test-value' },
) {
  return {
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': name,
    contexts: [{ name, context: { cluster: 'target', user: 'local', namespace: 'widgets' } }],
    clusters: [{ name: 'target', cluster: { server, 'certificate-authority-data': 'private-ca-test' } }],
    users: [{ name: 'local', user }],
  }
}

async function write(path: string, value: object) {
  await writeFile(path, JSON.stringify(value), { mode: 0o600 })
  return path
}

test('discovers every valid context, deduplicates paths, skips backups and never returns auth material', async () => {
  const doc = config('alpha')
  doc.contexts.push({ name: 'another', context: { ...doc.contexts[0].context, namespace: 'other' } })
  const file = await write(join(kube, 'config'), doc)
  await write(join(kube, 'config.bak-20261212'), doc)
  await writeFile(join(kube, 'broken'), 'clusters: [{torn')
  await writeFile(join(kube, 'other.yaml'), 'apiVersion: v1\nkind: Secret\n')
  const extra = await write(join(home, 'outside'), config('alpha'))
  process.env.KUBECONFIG = [file, extra].join(delimiter)
  const all = await discover([extra, join(home, 'absent')])
  assert.equal(all.length, 3)
  assert.deepEqual(all, await discover())
  assert.equal(new Set(all.map((c) => c.id)).size, 3)
  assert.equal(all.filter((c) => c.context === 'alpha').length, 2)
  assert.doesNotMatch(JSON.stringify(all), /private-test|private-ca|cluster\.invalid/)
  assert.equal(JSON.stringify(all).includes(home), false)
  const c = all.find((c) => c.context === 'another')!
  assert.equal(c.namespace, 'other')
  assert.equal(c.provider, 'Kubernetes')
  assert.equal(c.source, 'config')
  assert.equal(c.auth, 'Token')
  await prepare(c.id)
  assert.deepEqual(kubectlArgs(c.id), ['--kubeconfig', file, '--context', 'another'])
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(doc))
  assert.throws(() => kubectlArgs('invented'), /Unknown cluster/)
})

test('supports extensionless YAML and an explicit symlink without expanding unrelated directories', async () => {
  const path = join(home, 'actual')
  await writeFile(
    path,
    'kind: Config\nclusters:\n  - name: a\n    cluster: {server: "https://k8s.invalid"}\ncontexts:\n  - name: dev\n    context: {cluster: a}\n',
  )
  await symlink(path, join(kube, 'config'))
  await mkdir(join(kube, 'cache'))
  await write(join(kube, 'cache', 'unused'), config('hidden'))
  const [c, next] = await discover([path])
  assert.equal(next, undefined)
  assert.equal(c.namespace, 'default')
  assert.equal(c.environment, 'dev')
  assert.equal(c.connection, 'direct')
  assert.deepEqual(kubectlArgs(c.id), ['--kubeconfig', path, '--context', 'dev'])
})

test('identifies managed contexts from token helper flags without executing the helper', async () => {
  for (const kind of ['cluster', 'clusternamespace']) {
    const args = [
      'ce',
      'cluster',
      'generate-token',
      '--cluster-id',
      'ocid1.' + kind + '.example.test',
      '--region',
      'us-example-1',
      '--auth',
      'security_token',
      '--profile',
      'test-profile',
    ]
    await write(
      join(kube, kind + '-ppe'),
      config('context-' + kind, undefined, { exec: { command: 'oci', args } }),
    )
  }
  const list = await discover()
  assert.deepEqual(list.map((c) => c.provider).sort(), ['OKE', 'OMK'])
  for (const c of list) {
    assert.equal(c.region, 'us-example-1')
    assert.equal(c.environment, 'ppe')
    assert.equal(c.auth, 'Local session')
    assert.doesNotMatch(JSON.stringify(c), /test-profile|ocid1/)
    await prepare(c.id)
  }
})

test('blocks arbitrary exec plugins, malicious helper arguments and unreviewed config replacements', async () => {
  const file = await write(join(kube, 'config'), config('same'))
  const [original] = await discover()
  await write(
    file,
    config('same', undefined, {
      exec: { command: '/tmp/untrusted/oci', args: ['ce', 'cluster', 'generate-token'] },
    }),
  )
  assert.throws(() => kubectlArgs(original.id), /changed/)
  await assert.rejects(prepare(original.id), /changed/)
  const [replacement] = await discover()
  assert.equal(replacement.id, original.id)
  await assert.rejects(prepare(original.id), /Credential plugin blocked/)
  assert.throws(() => kubectlArgs(original.id), /Credential plugin blocked/)
  process.env.KUBEDECK_TRUSTED_CONFIGS = file
  await discover()
  assert.equal(kubectlArgs(original.id)[1], file)
  delete process.env.KUBEDECK_TRUSTED_CONFIGS
  const args = [
    'ce',
    'cluster',
    'generate-token',
    '--cluster-id',
    'ocid1.cluster.test',
    '--region',
    'us-test-1',
  ]
  await write(
    file,
    config('same', undefined, {
      exec: { command: 'oci', args: [...args, '--endpoint', 'https://bad.invalid'] },
    }),
  )
  await discover()
  assert.throws(() => kubectlArgs(original.id), /Credential plugin blocked/)
  await write(
    file,
    config('same', undefined, { exec: { command: 'oci', args, env: [{ name: 'PATH', value: '/tmp' }] } }),
  )
  await discover()
  assert.throws(() => kubectlArgs(original.id), /Credential plugin blocked/)
})

test('detects and reuses an existing local listener, reports a closed tunnel, and never owns it', async () => {
  const listener = createServer((socket) => socket.end())
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  const port = address.port
  try {
    await write(join(kube, 'config'), config('local', 'https://127.0.0.1:' + port))
    const [c] = await discover()
    assert.equal(c.localPort, port)
    assert.equal(c.connection, 'loopback')
    await Promise.all([prepare(c.id), prepare(c.id)])
    cleanup()
    assert.ok(listener.listening)
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()))
  }
  const [c] = await discover()
  await assert.rejects(prepare(c.id), /No local tunnel/)
})

test('rejects ambiguous tunnel mappings and SSH options masquerading as jump hosts', async () => {
  await write(join(kube, 'one'), config('shared'))
  await write(join(kube, 'two'), config('shared'))
  const file = join(home, 'routes.json')
  const route = { jump: 'example', host: 'api.example.invalid' }
  process.env.KUBEDECK_TUNNELS = await write(file, { shared: route })
  const [c] = await discover()
  await assert.rejects(prepare(c.id), /Ambiguous/)
  await write(file, { [c.id]: { ...route, jump: '-oProxyCommand=malicious' } })
  await discover()
  await assert.rejects(prepare(c.id), /Invalid SSH mapping/)
  await write(file, { [c.id]: { ...route, host: 'foo:2222:bar' } })
  await discover()
  await assert.rejects(prepare(c.id), /Invalid SSH mapping/)
})

test(
  'auto-forwards with a fake SSH process on loopback, preserves TLS and shares concurrent startup',
  { skip: process.platform === 'win32' },
  async () => {
    const file = await write(join(kube, 'primary'), config('work', 'https://localhost:6443/prefix'))
    const route = { jump: 'test-alias', host: 'api.example.invalid', port: 6443 }
    process.env.KUBEDECK_TUNNELS = await write(join(home, 'routes.json'), { 'primary:work': route })
    const log = join(home, 'invocations')
    // This executable only opens a local listener. It never invokes ssh or a Kubernetes endpoint.
    await writeFile(
      join(home, 'ssh'),
      [
        '#!/usr/bin/env node',
        'const args = process.argv.slice(2);',
        "require('node:fs').appendFileSync(" + JSON.stringify(log) + ", JSON.stringify(args) + '\\n');",
        "const port = Number(args[args.indexOf('-L') + 1].split(':')[1]);",
        "require('node:net').createServer(s => s.end()).listen(port, '127.0.0.1');",
      ].join('\n'),
      { mode: 0o700 },
    )
    process.env.PATH = home + delimiter + process.env.PATH
    const [c] = await discover()
    assert.equal(c.connection, 'ssh')
    assert.throws(() => kubectlArgs(c.id), /has not connected/)
    await Promise.all([prepare(c.id), prepare(c.id), prepare(c.id)])
    await discover()
    await prepare(c.id)
    const flags = kubectlArgs(c.id)
    assert.deepEqual(flags.slice(0, 4), ['--kubeconfig', file, '--context', 'work'])
    assert.match(flags[5], /^https:\/\/127\.0\.0\.1:\d+\/prefix$/)
    assert.deepEqual(flags.slice(6), ['--tls-server-name', 'api.example.invalid'])
    const calls = (await readFile(log, 'utf8')).trim().split('\n')
    assert.equal(calls.length, 1)
    const args: string[] = JSON.parse(calls[0])
    assert.ok(args.includes('StrictHostKeyChecking=yes') && args.includes('BatchMode=yes'))
    assert.equal(args.at(-1), 'test-alias')
    cleanup()
    assert.throws(() => kubectlArgs(c.id), /has not connected/)
  },
)

function managed(
  name: string,
  endpoint: string,
  options: {
    ca?: string
    cluster?: string
    region?: string
    cli?: string
    tlsName?: string
    insecure?: boolean
    proxy?: boolean
  } = {},
) {
  const args = [
    'ce',
    'cluster',
    'generate-token',
    '--cluster-id',
    options.cluster ?? 'ocid1.cluster.test.same',
    '--region',
    options.region ?? 'us-example-1',
    '--profile',
    name,
  ]
  const doc = config(name, endpoint, { exec: { command: options.cli || 'oci', args } })
  Object.assign(doc.clusters[0].cluster, {
    'certificate-authority-data': options.ca ?? 'Y2VydGlmaWNhdGU=',
    ...(options.tlsName && { 'tls-server-name': options.tlsName }),
    ...(options.insecure && { 'insecure-skip-tls-verify': true }),
    ...(options.proxy && { 'proxy-url': 'https://proxy.invalid' }),
  })
  return doc
}

test('only an explicitly healthy TLS loopback peer can supply a route and never replaces the source credentials', async () => {
  const listener = createServer((socket) => socket.end())
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = listener.address()
    assert.ok(address && typeof address !== 'string')
    const endpoint = 'https://127.0.0.1:' + address.port
    const source = managed('original', 'https://legacy.invalid', { tlsName: 'original.invalid' })
    const sourcePath = await write(join(kube, 'a'), source)
    const peer = managed('peer', endpoint, { tlsName: 'other.invalid' })
    const peerPath = await write(join(kube, 'b'), peer)
    const [a, b] = await discover()
    const base = ['--kubeconfig', sourcePath, '--context', 'original']
    assert.equal(tryLocalAlias(a.id, [a.id, 'unknown']), undefined)
    assert.deepEqual(kubectlArgs(a.id), base)
    assert.equal(tryLocalAlias(a.id, [b.id]), b.id)
    assert.deepEqual(kubectlArgs(a.id), [...base, '--server', endpoint])
    await prepare(a.id)
    assert.deepEqual(kubectlArgs(b.id), ['--kubeconfig', peerPath, '--context', 'peer'])
    assert.equal(await readFile(sourcePath, 'utf8'), JSON.stringify(source))
    assert.equal(await readFile(peerPath, 'utf8'), JSON.stringify(peer))
    clearLocalAlias(a.id)
    assert.deepEqual(kubectlArgs(a.id), base)
    assert.equal(tryLocalAlias(a.id, [b.id]), b.id)
    await discover()
    assert.deepEqual(kubectlArgs(a.id), base)
    assert.equal(tryLocalAlias(a.id, [b.id]), b.id)
    await write(peerPath, managed('peer', endpoint, { ca: 'bmV3' }))
    assert.throws(() => kubectlArgs(a.id), /changed/)
    await assert.rejects(prepare(a.id), /changed/)
    assert.equal(tryLocalAlias(a.id, [b.id]), undefined)
    await write(peerPath, peer)
    await write(sourcePath, managed('original', 'https://changed.invalid'))
    assert.equal(tryLocalAlias(a.id, [b.id]), undefined)
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()))
  }
})

test('aliases never match a different identity, CA, region, unverified helper, anonymous context or proxy', async () => {
  const endpoint = 'https://127.0.0.1:16443'
  await write(join(kube, 'a'), managed('source', 'https://legacy.invalid'))
  const cases = [
    managed('ca', endpoint, { ca: 'b3RoZXI=' }),
    managed('empty-ca', endpoint, { ca: '' }),
    managed('id', endpoint, { cluster: 'ocid1.cluster.test.different' }),
    managed('empty-id', endpoint, { cluster: '' }),
    managed('region', endpoint, { region: 'us-elsewhere-1' }),
    managed('other', endpoint, { cli: '/tmp/oci' }),
    managed('proxy', endpoint, { proxy: true }),
    managed('remote', 'https://remote.invalid'),
    managed('path', endpoint + '/prefix'),
    managed('plain', 'http://127.0.0.1:16443'),
    managed('insecure', endpoint, { insecure: true }),
    managed('omk-test', endpoint),
    config('anonymous', endpoint, {}),
  ]
  const paths: string[] = []
  for (let i = 0; i < cases.length; i++) paths.push(await write(join(kube, 'b' + i), cases[i]))
  process.env.KUBEDECK_TRUSTED_CONFIGS = paths.join(delimiter)
  const [a, ...peers] = await discover()
  assert.equal(peers.length, cases.length)
  for (const peer of peers) {
    assert.equal(tryLocalAlias(a.id, [peer.id]), undefined, peer.context)
    assert.equal(tryLocalAlias(peer.id, [a.id]), undefined)
  }
  assert.deepEqual(kubectlArgs(a.id), ['--kubeconfig', join(kube, 'a'), '--context', 'source'])
})

const editorArgs = ['token', '--cluster-id', 'cluster-a', '--region', 'zone-one', '--profile', 'reader']

function editorConfig(name: string, endpoint: string, args = editorArgs, target: object = {}) {
  const doc = config(name, endpoint, { exec: { command: 'fixture-login', args } })
  Object.assign(doc.clusters[0].cluster, { 'certificate-authority-data': 'Y2VydGlmaWNhdGU=', ...target })
  return doc
}

test('editor route reuse preserves the selected file, context and TLS identity', async () => {
  process.env.KUBEDECK_EDITOR = 'true'
  const endpoint = 'https://127.0.0.1:16443'
  const source = editorConfig('original', 'https://api.invalid', editorArgs, {
    'tls-server-name': 'api.invalid',
  })
  const peer = editorConfig('local', endpoint, editorArgs, { 'tls-server-name': 'peer.invalid' })
  const files = [await write(join(home, 'a'), source), await write(join(home, 'b'), peer)]
  process.env.KUBEDECK_TRUSTED_CONFIGS = files.join(delimiter)
  const [a, b] = await discover(files, { explicitOnly: true })
  const base = ['--kubeconfig', files[0], '--context', 'original']
  assert.equal(a.provider, 'Kubernetes')
  assert.equal(tryLocalAlias(a.id, []), undefined)
  assert.equal(tryLocalAlias(a.id, [b.id]), b.id)
  assert.deepEqual(kubectlArgs(a.id), [...base, '--server', endpoint])
  assert.deepEqual(kubectlArgs(b.id), ['--kubeconfig', files[1], '--context', 'local'])
  assert.equal(await readFile(files[0], 'utf8'), JSON.stringify(source))
  assert.equal(await readFile(files[1], 'utf8'), JSON.stringify(peer))
  await write(files[1], editorConfig('local', endpoint, [...editorArgs, '--changed']))
  assert.throws(() => kubectlArgs(a.id), /changed/)
  assert.equal(tryLocalAlias(a.id, [b.id]), undefined)
  assert.deepEqual(kubectlArgs(a.id), base)
})

test('editor routes reject mismatched trust anchors, helper arguments, untrusted files and insecure TLS', async () => {
  process.env.KUBEDECK_EDITOR = 'true'
  const endpoint = 'https://127.0.0.1:16443'
  const source = await write(join(home, 'a'), editorConfig('original', 'https://api.invalid'))
  const candidates = [
    editorConfig('ca', endpoint, editorArgs, { 'certificate-authority-data': 'b3RoZXI=' }),
    editorConfig(
      'cluster',
      endpoint,
      editorArgs.map((s) => (s === 'cluster-a' ? 'cluster-b' : s)),
    ),
    editorConfig(
      'region',
      endpoint,
      editorArgs.map((s) => (s === 'zone-one' ? 'zone-two' : s)),
    ),
    editorConfig(
      'profile',
      endpoint,
      editorArgs.map((s) => (s === 'reader' ? 'other' : s)),
    ),
    editorConfig('insecure', endpoint, editorArgs, { 'insecure-skip-tls-verify': true }),
    editorConfig('untrusted', endpoint),
  ]
  const files = [source]
  for (const [index, doc] of candidates.entries()) files.push(await write(join(home, 'b' + index), doc))
  process.env.KUBEDECK_TRUSTED_CONFIGS = files.slice(0, -1).join(delimiter)
  const [a, ...peers] = await discover(files, { explicitOnly: true })
  assert.equal(peers.length, candidates.length)
  for (const peer of peers) assert.equal(tryLocalAlias(a.id, [peer.id]), undefined, peer.context)
  assert.deepEqual(kubectlArgs(a.id), ['--kubeconfig', source, '--context', 'original'])
  assert.throws(() => kubectlArgs(peers.at(-1)!.id), /Credential plugin blocked/)
})

test('an existing SSH mapping wins and aliases cannot be chained or survive cleanup', async () => {
  await write(join(kube, 'a'), managed('original', 'https://legacy.invalid'))
  await write(join(kube, 'b'), managed('local', 'https://127.0.0.1:16443', { tlsName: 'kubernetes.invalid' }))
  await write(join(kube, 'c'), managed('local2', 'https://127.0.0.1:26443'))
  const [a, b, c] = await discover()
  assert.equal(tryLocalAlias(a.id, [b.id]), b.id)
  assert.deepEqual(kubectlArgs(a.id).slice(4), [
    '--server',
    'https://127.0.0.1:16443',
    '--tls-server-name',
    'kubernetes.invalid',
  ])
  cleanup()
  assert.equal(kubectlArgs(a.id).length, 4)
  assert.equal(tryLocalAlias(b.id, [c.id]), c.id)
  assert.equal(tryLocalAlias(a.id, [b.id]), undefined)
  const route = { jump: 'alias', host: 'api.invalid' }
  process.env.KUBEDECK_TUNNELS = await write(join(home, 'routes.json'), { [b.id]: route })
  await discover()
  assert.equal(tryLocalAlias(b.id, [c.id]), undefined)
  assert.equal(tryLocalAlias(a.id, [b.id]), undefined)
})
