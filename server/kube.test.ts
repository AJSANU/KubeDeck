import test from 'node:test'
import assert from 'node:assert/strict'
import { command } from './console'
import { kubeTest } from './kube'
import type { nodeTerminal } from './nodeAccess'

const { dispatch, redact, helmArgs, parseResources, errorText } = kubeTest
const base = { name: 'api', namespace: 'demo', resource: 'deployments.apps' }
const mutate = { ...base, confirm: 'api' }

// No CLI, kubeconfig, environment discovery or network access in these tests.
function fixture(
  response: string | ((args: string[]) => string) = '',
  terminal: typeof nodeTerminal = {
    supported: false,
    async aliasFor() {
      return undefined
    },
    async open() {
      throw new Error('No real terminal permitted')
    },
  },
) {
  const calls: { args: string[]; input?: string; helm?: boolean; timeout?: number; max?: number }[] = []
  const request = (action: string, params: Record<string, any> = {}, writes = false): Promise<any> =>
    dispatch(
      'example',
      action,
      params,
      writes,
      async (args, opts, helm) => {
        calls.push({ args, input: opts?.stdin, helm, timeout: opts?.timeout, max: opts?.max })
        return typeof response === 'string' ? response : response(args)
      },
      async () => {
        throw new Error('No real connection permitted')
      },
      terminal,
    )
  return { request, calls }
}

test('reads the server version and parses resources with and without short names', async () => {
  assert.deepEqual(await fixture('{"gitVersion":"v1.33.1"}').request('connect'), { version: 'v1.33.1' })
  const rows = parseResources(
    [
      'pods                 po        v1                         true   Pod        [create delete list]',
      'widgets                        sample.local/v2            false  Widget     get,list,watch',
      'deployments          deploy    apps/v1                    true   Deployment [get list]  all',
    ].join('\n'),
  ).items
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], {
    name: 'pods',
    kind: 'Pod',
    namespaced: true,
    shortNames: ['po'],
    group: '',
    verbs: ['create', 'delete', 'list'],
  })
  assert.equal(rows[1].group, 'sample.local')
  assert.equal(rows[1].namespaced, false)
  assert.deepEqual(rows[1].shortNames, [])
  assert.deepEqual(rows[1].verbs, ['get', 'list', 'watch'])
})

test('uses bounded API list requests, encodes selectors and masks SecretList members without kind', async () => {
  const { calls, request } = fixture(
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'SecretList',
      metadata: { continue: 'more' },
      items: [{ metadata: { name: 'keys' }, data: { creds: 'sensitive-payload' } }],
    }),
  )
  const page = await request('list', {
    resource: 'secrets',
    namespace: 'demo',
    limit: 1,
    selector: 'team in (api,qa)',
  })
  assert.deepEqual(calls[0].args, [
    'get',
    '--raw=/api/v1/namespaces/demo/secrets?limit=1&labelSelector=team+in+%28api%2Cqa%29',
  ])
  assert.equal(page.items[0].kind, 'Secret')
  assert.equal(page.items[0].data.creds, '[REDACTED]')
  assert.equal(page.truncated, true)
  assert.equal(page.continue, 'more')
  assert.doesNotMatch(JSON.stringify(page), /sensitive-payload/)
})

test('supports custom resources, cluster resources, namespace-safe events and capped output', async () => {
  const { request, calls } = fixture('{"kind":"List","items":[{"kind":"Widget"},{"kind":"Widget"}]}')
  const page = await request('list', { resource: 'widgets.sample.local', limit: 1 })
  assert.deepEqual(calls[0].args, ['get', 'widgets.sample.local', '-A', '-o', 'json', '--chunk-size=250'])
  assert.equal(page.items.length, 1)
  assert.equal(page.truncated, true)
  await request('list', { resource: 'nodes', namespace: 'unrelated' })
  assert.match(calls[1].args[1], /^--raw=\/api\/v1\/nodes\?/)
  await request('list', {
    resource: 'events',
    namespace: 'demo',
    fieldSelector: 'involvedObject.uid=123-456',
  })
  assert.match(calls[2].args[1], /\/namespaces\/demo\/events\?.*fieldSelector=involvedObject.uid%3D123-456/)
})

test('redacts literal env, command args, credentials, configuration data, private keys and managed fields', () => {
  const obj = redact({
    kind: 'Pod',
    metadata: {
      name: 'api',
      managedFields: [{ manager: 'private-test' }],
      annotations: { 'kubectl.kubernetes.io/last-applied-configuration': 'private-test', owner: 'team' },
    },
    spec: {
      containers: [
        { env: [{ name: 'X', value: 'private-test' }], args: ['private-test'], command: ['private-test'] },
      ],
    },
    status: { message: 'Authorization: Bearer private-test' },
    accessToken: 'private-test',
    api_key: 'private-test',
    source: '-----BEGIN PRIVATE KEY-----\nprivate-test\n-----END PRIVATE KEY-----',
    other: {
      kind: 'ConfigMap',
      metadata: { annotations: { old: 'private-test' } },
      data: { settings: 'private-test' },
    },
  })
  assert.equal(obj.metadata.annotations.owner, 'team')
  assert.doesNotMatch(JSON.stringify(obj), /private-test|managedFields|last-applied/)
  assert.doesNotMatch(errorText('error /Users/example/.kube/test token=private-test'), /private-test|example/)
})

test('rejects paths, injected flags, unbounded requests and invalid identifiers before execution', async () => {
  const { request, calls } = fixture()
  for (const [action, params] of [
    ['list', { resource: '--raw=/api' }],
    ['list', { resource: 'pods/exec' }],
    ['list', { resource: 'pods', selector: 'x; cat /etc/passwd' }],
    ['list', { resource: 'pods', limit: 999999 }],
    ['get', { ...base, name: '../target' }],
    ['get', { ...base, namespace: '--context=other' }],
    ['logs', { ...base, since: '-f' }],
    ['logs', { ...base, container: '../file' }],
    ['forward', { ...base, localPort: 0, remotePort: 8080 }],
    ['forward', { ...base, localPort: 8080, remotePort: '8:80' }],
  ] as const)
    await assert.rejects(request(action, params), /Invalid|must be/)
  assert.equal(calls.length, 0)
})

test('log flags have fixed bounds, output is scrubbed and metrics can be partial', async () => {
  const { request, calls } = fixture('password=private-test\nready')
  const result = await request('logs', {
    ...base,
    container: 'app',
    previous: true,
    timestamps: true,
    tail: 20,
    since: '5m',
  })
  assert.deepEqual(calls[0].args, [
    'logs',
    'api',
    '-n',
    'demo',
    '-c',
    'app',
    '--tail=20',
    '--limit-bytes=2097152',
    '--previous',
    '--timestamps',
    '--since=5m',
  ])
  assert.doesNotMatch(result.text, /private-test/)
  const metrics = await fixture((args) => {
    if (args[1].endsWith('/nodes')) throw new Error('forbidden')
    return '{"items":[{"containers":[]}]}'
  }).request('metrics', { namespace: 'demo' })
  assert.equal(metrics.partial, true)
  assert.equal(metrics.pods.length, 1)
  assert.equal(metrics.nodes.length, 0)
})

test('every mutation requires both an enabled session and exact object confirmation', async () => {
  const { request, calls } = fixture()
  for (const action of [
    'apply',
    'delete',
    'restart',
    'evict',
    'nodeConnect',
    'pauseRollout',
    'resumeRollout',
    'suspendSchedule',
    'resumeSchedule',
    'scale',
    'rollback',
    'exec',
    'cordon',
    'uncordon',
    'drain',
    'helmRollback',
    'helmUninstall',
    'helmInstall',
    'helmUpgrade',
  ]) {
    await assert.rejects(request(action, mutate), /disabled/)
    await assert.rejects(request(action, { ...base, confirm: 'other' }, true), /Confirm/)
  }
  assert.equal(calls.length, 0)
})

test('eviction enforces the pod UID and never falls back to deletion when a budget blocks it', async () => {
  const { request, calls } = fixture('accepted')
  const pod = { ...mutate, resource: 'pods', uid: 'uid-001' }
  await request('evict', pod, true)
  assert.deepEqual(calls[0].args, ['create', '--raw=/api/v1/namespaces/demo/pods/api/eviction', '-f', '-'])
  assert.deepEqual(JSON.parse(calls[0].input!), {
    apiVersion: 'policy/v1',
    kind: 'Eviction',
    metadata: { namespace: 'demo', name: 'api' },
    deleteOptions: { preconditions: { uid: pod.uid } },
  })
  for (const uid of [undefined, '', '../x', {}, 'a b', '-n'])
    await assert.rejects(request('evict', { ...pod, uid }, true), /pod UID/)
  await assert.rejects(request('evict', { ...pod, name: 'pod:foo', confirm: 'pod:foo' }, true), /pod name/)
  assert.equal(calls.length, 1)
  const denied = fixture(() => {
    throw new Error('Disruption budget blocked eviction.')
  })
  await assert.rejects(denied.request('evict', pod, true), /Disruption budget/)
  assert.equal(denied.calls.length, 1)
  assert.deepEqual(denied.calls[0].args, calls[0].args)
})

test('deployment rollout and CronJob schedule changes only target the named object in its namespace', async () => {
  const { request, calls } = fixture('ok')
  await request('pauseRollout', mutate, true)
  await request('resumeRollout', { ...mutate, resource: 'deployments' }, true)
  await request('suspendSchedule', { ...mutate, resource: 'cronjobs' }, true)
  await request('resumeSchedule', { ...mutate, resource: 'cronjobs.batch' }, true)
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ['rollout', 'pause', 'deployments.apps/api', '-n', 'demo'],
      ['rollout', 'resume', 'deployments/api', '-n', 'demo'],
      ['patch', 'cronjobs/api', '-n', 'demo', '--type=merge', '-p', '{"spec":{"suspend":true}}'],
      ['patch', 'cronjobs.batch/api', '-n', 'demo', '--type=merge', '-p', '{"spec":{"suspend":false}}'],
    ],
  )
})

test('eviction, rollout and schedule changes require an explicit namespace and the correct resource', async () => {
  const { request, calls } = fixture()
  for (const [action, resource, wrong] of [
    ['evict', 'pods', 'deployments'],
    ['pauseRollout', 'deployments', 'statefulsets'],
    ['resumeRollout', 'deployments', 'deployments.example.org'],
    ['suspendSchedule', 'cronjobs', 'jobs'],
    ['resumeSchedule', 'cronjobs', 'cronjobs.example.org'],
  ]) {
    const params = { ...mutate, resource, uid: 'uid-abc' }
    await assert.rejects(request(action, { ...params, namespace: '' }, true), /namespace/)
    await assert.rejects(request(action, { ...params, resource: wrong }, true), /Select/)
  }
  assert.equal(calls.length, 0)
})

test('scopes mutation argv, bounds replicas, avoids forced drain and isolates exec arguments', async () => {
  const { request, calls } = fixture('ok')
  await request('scale', { ...mutate, replicas: 0 }, true)
  assert.deepEqual(calls[0].args, ['scale', 'deployments.apps/api', '-n', 'demo', '--replicas=0'])
  await assert.rejects(request('scale', { ...mutate, replicas: -1 }, true), /Replicas/)
  await assert.rejects(request('delete', { ...mutate, namespace: '' }, true), /namespace/)
  await request('drain', { ...mutate, resource: 'nodes' }, true)
  assert.deepEqual(calls[1].args, ['drain', 'api', '--ignore-daemonsets', '--timeout=2m'])
  await request(
    'exec',
    { ...mutate, resource: 'pods', command: ['printf', '%s', '--context=other && echo value'] },
    true,
  )
  assert.deepEqual(calls[2].args, [
    'exec',
    'api',
    '-n',
    'demo',
    '--',
    'printf',
    '%s',
    '--context=other && echo value',
  ])
})

test('server dry-run and apply send only a single validated JSON object on stdin', async () => {
  const { request, calls } = fixture('configured')
  const yaml =
    'apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: api}\nspec: {replicas: 2}\nstatus: {replicas: 1}'
  await request('dryRun', { ...base, yaml })
  assert.ok(calls[0].args.includes('--dry-run=server'))
  assert.deepEqual(JSON.parse(calls[0].input!), {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'api', namespace: 'demo' },
    spec: { replicas: 2 },
  })
  await request('apply', { ...mutate, yaml }, true)
  assert.ok(!calls[1].args.includes('--dry-run=server'))
  for (const bad of [
    yaml + '\n---\n' + yaml,
    yaml + '\nmetadata: {}',
    yaml.replace('name: api', 'name: other'),
    yaml.replace('name: api', 'name: api, namespace: other'),
    yaml.replace('Deployment', 'Secret'),
    yaml.replace('Deployment', 'StatefulSet'),
    yaml + '\nconfig: {clusters: [], contexts: [], users: []}',
    yaml + '\naccess: {privileged: true}',
    yaml + '\nvolume: {hostPath: {path: /}}',
    yaml + '\nraw: "[REDACTED]"',
    yaml + '\nx: &alias [1]\ny: *alias',
    yaml + '\nenv: [{name: PASSWORD, value: sensitive}]',
    yaml + '\nx: !!unsupported value',
  ]) {
    await assert.rejects(request('apply', { ...mutate, yaml: bad }, true))
  }
  assert.equal(calls.length, 2)
})

test('Helm maps connection overrides and rejects paths or remote URLs in chart selection', async () => {
  const { request, calls } = fixture('do not expose generated notes')
  assert.deepEqual(
    helmArgs([
      '--kubeconfig',
      'local',
      '--context',
      'demo',
      '--server',
      'tunnel',
      '--tls-server-name',
      'api',
    ]),
    [
      '--kubeconfig',
      'local',
      '--kube-context',
      'demo',
      '--kube-apiserver',
      'tunnel',
      '--kube-tls-server-name',
      'api',
    ],
  )
  for (const chart of [
    'https://example.invalid/chart',
    '/local/path',
    '../chart',
    '--post-renderer=example',
  ]) {
    await assert.rejects(request('helmInstall', { ...mutate, chart }, true), /Invalid chart/)
  }
  const result = await request(
    'helmUpgrade',
    { ...mutate, chart: 'demo/web', version: '1.2.3', values: 'replicas: 3' },
    true,
  )
  assert.equal(calls[0].helm, true)
  assert.equal(calls[0].input, '{"replicas":3}')
  assert.doesNotMatch(result.text, /generated notes/)
})

test('console maps only supported read-only commands to typed actions', () => {
  assert.deepEqual(command('kubectl get pods -A -l "app in (api,web)"', 'demo'), {
    action: 'list',
    params: { namespace: '', resource: 'pods', selector: 'app in (api,web)' },
  })
  assert.deepEqual(command('get deploy/api -o yaml -n demo', ''), {
    action: 'get',
    params: { resource: 'deploy', name: 'api', namespace: 'demo', output: 'yaml' },
  })
  assert.deepEqual(command('logs pod/api --since=1h --tail=25 --previous -c worker', 'demo'), {
    action: 'logs',
    params: { namespace: 'demo', name: 'api', container: 'worker', since: '1h', tail: 25, previous: true },
  })
  assert.equal(command('top po -A', 'demo').params.resource, 'pods')
  assert.equal(command('auth can-i get pods -n demo', '').action, 'canI')
  assert.equal(command('auth can-i --list', 'demo').action, 'permissions')
  assert.equal(command('rollout history deployment/api', 'demo').action, 'rolloutHistory')
  assert.equal(command('describe pod api', 'demo').action, 'describe')
})

test('console blocks writes, flag injection, shell syntax and ambiguous targets', () => {
  for (const input of [
    'delete pods api',
    'kubectl exec pod -- sh',
    'get pods --raw /api',
    'get pods --context=other',
    'get pods --kubeconfig=/tmp/file',
    'get pods | cat',
    'get pods; pwd',
    'get pods $(date)',
    'logs pod --tail=-1',
    'get pods -n demo -A',
    'get pods -n demo -n other',
    'rollout restart deploy/api',
    'get pods -o jsonpath=foo',
    'get pods/../../tmp',
    'get pods\nget secrets',
    'describe pods',
    'auth can-i --list --as=admin',
  ]) {
    assert.throws(() => command(input, 'demo'), Error, input)
  }
})

test('retries a smaller page only when the CLI byte limit is exceeded', async () => {
  const { calls, request } = fixture((args) => {
    if (args[1].includes('limit=500'))
      throw new Error('Response is too large. Narrow the namespace or selector.')
    return '{"items":[],"metadata":{"continue":"page-2"}}'
  })
  const result = await request('list', { resource: 'pods' })
  assert.equal(calls.length, 2)
  assert.match(calls[1].args[1], /limit=250/)
  assert.equal(result.truncated, true)
})

test('console top reads only the selected metrics endpoint and can-i distinguishes denial', async () => {
  const { calls, request } = fixture('{"items":[{"metadata":{"name":"api"}},{"metadata":{"name":"worker"}}]}')
  const op = command('top pod api -n demo', '')
  const result = await request(op.action, op.params)
  assert.equal(result.items.length, 1)
  assert.equal(calls.length, 1)
  assert.match(calls[0].args[1], /namespaces\/demo\/pods$/)
  const permission = command('auth can-i get pods -A', 'demo')
  const denial = fixture('no\n')
  assert.equal((await denial.request(permission.action, permission.params)).allowed, false)
  assert.deepEqual(denial.calls[0].args, ['auth', 'can-i', 'get', 'pods', '-A'])
})

const node = {
  resource: 'nodes',
  name: 'worker-02.example',
  confirm: 'worker-02.example',
  uid: 'node-abc',
  expectedAlias: 'worker-beta',
}
const nodeReply = JSON.stringify({ kind: 'Node', metadata: { name: node.name, uid: node.uid } })

test('node logs use only bounded service queries and sanitize output and errors', async () => {
  const { request, calls } = fixture('ready token=private-test')
  for (const [service, tail] of [
    ['kubelet', 100],
    ['containerd', 250],
    ['kube-proxy', 500],
    ['crio', 1000],
  ] as const) {
    const data = await request('nodeLogs', { ...node, service, tail })
    assert.equal(data.text, 'ready token=[REDACTED]')
    const last = calls.at(-1)!
    assert.deepEqual(last.args, [
      'get',
      '--raw=/api/v1/nodes/worker-02.example/proxy/logs/?query=' + service + '&tailLines=' + tail,
    ])
    assert.equal(last.max, 2 * 1024 * 1024)
    assert.equal(last.timeout, 18000)
  }
  const params = { ...node, service: 'kubelet', tail: 100 }
  for (const override of [
    { service: 'other' },
    { service: '/etc/passwd' },
    { service: 'kubelet&pattern=.' },
    { service: ['kubelet'] },
    { tail: 999999 },
    { tail: '100' },
    { tail: 0 },
  ])
    await assert.rejects(request('nodeLogs', { ...params, ...override }), /supported/)
  assert.equal(calls.length, 4)
  await assert.rejects(
    fixture('<!doctype html><title>private-test</title>').request('nodeLogs', params),
    /kubelet system log query/,
  )
  await assert.rejects(
    fixture(() => {
      throw Error('Forbidden private-test')
    }).request('nodeLogs', params),
    /^Error: Access denied[^]*nodes\/proxy\.$/,
  )
  await assert.rejects(
    fixture(() => {
      throw Error('Response is too large')
    }).request('nodeLogs', params),
    /fewer lines/,
  )
})

test('node operations reject invalid paths, resource types, namespaces and client-provided aliases', async () => {
  const { request, calls } = fixture()
  for (const action of ['nodeLogs', 'nodeAccess', 'nodeConnect']) {
    for (const name of [
      '../pod',
      'name./proxy',
      '--help',
      'abc?x',
      'node..test',
      'node:81',
      '-abc',
      'a'.repeat(64),
      'a\n',
    ]) {
      await assert.rejects(request(action, { ...node, name, confirm: name }, true), /Invalid/)
    }
    for (const override of [{ resource: 'pods' }, { namespace: 'demo' }, { alias: 'user-chosen' }])
      await assert.rejects(request(action, { ...node, ...override }, true), /Select a node|local mapping/)
  }
  assert.equal(calls.length, 0)
})

test('node connection requires write mode and a confirmed current node with a trusted local alias', async () => {
  const opened: string[] = []
  const terminal = {
    supported: true,
    async aliasFor(id: string, name: string) {
      return id === 'example' && name === node.name ? 'worker-beta' : undefined
    },
    async open(alias: string) {
      opened.push(alias)
    },
  }
  const { request, calls } = fixture(nodeReply, terminal)
  assert.deepEqual(await request('nodeAccess', node), { alias: 'worker-beta', canOpen: false })
  assert.deepEqual(await request('nodeAccess', node, true), { alias: 'worker-beta', canOpen: true })
  await assert.rejects(request('nodeConnect', node), /disabled/)
  await assert.rejects(
    request('nodeConnect', { ...node, expectedAlias: 'prior-target' }, true),
    /mapping changed/,
  )
  await assert.rejects(request('nodeConnect', { ...node, confirm: 'other' }, true), /Confirm/)
  await assert.rejects(request('nodeConnect', { ...node, uid: '' }, true), /Invalid node UID/)
  await assert.rejects(
    request('nodeConnect', { ...node, name: 'other', confirm: 'other' }, true),
    /Add an SSH alias/,
  )
  assert.equal(calls.length, 0)
  await assert.rejects(request('nodeConnect', { ...node, uid: 'node-old' }, true), /node changed/)
  let reads = 0
  await assert.rejects(
    fixture(nodeReply, {
      ...terminal,
      async aliasFor() {
        return ++reads === 1 ? 'worker-beta' : 'other'
      },
    }).request('nodeConnect', node, true),
    /mapping changed/,
  )
  const copy = fixture(nodeReply, { ...terminal, supported: false })
  assert.equal((await copy.request('nodeAccess', node, true)).canOpen, false)
  assert.match((await copy.request('nodeConnect', node, true)).text, /Copy the SSH command/)
  assert.deepEqual(opened, [])
  await request('nodeConnect', node, true)
  assert.deepEqual(calls.at(-1)?.args, ['get', 'nodes/worker-02.example', '-o', 'json'])
  assert.deepEqual(opened, ['worker-beta'])
})
