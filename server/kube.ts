import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { parseDocument, stringify } from 'yaml'
import { kubectlArgs, prepare } from './connections'
import { nodeTerminal } from './nodeAccess'

type Params = Record<string, any>
type Options = { stdin?: string; timeout?: number; max?: number; allowNo?: boolean; eviction?: boolean }
type Run = (args: string[], options?: Options, helm?: boolean) => Promise<string>
const MASK = '[REDACTED]'
const MiB = 1024 * 1024
const sensitive =
  /(?:pass(?:word|phrase|wd)|secret(?:data|value|key)?$|credential|auth(?:orization)?$|api[-_.]?key|client[-_.]?key|access[-_.]?key|private[-_.]?key|tls\.key|cookie|token$|token[-_.]?value|kube[-_.]?config|dockerconfigjson)/i
const dangerousKey = /^(?:__proto__|prototype|constructor)$/
const dns = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/
const resourcePattern = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/i

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
function field(value: unknown, pattern: RegExp, label: string, max = 253): string {
  check(
    typeof value === 'string' && value.length <= max && !/[\0\r\n]/.test(value) && pattern.test(value),
    'Invalid ' + label + '.',
  )
  return value
}
function integer(value: unknown, min: number, max: number, label: string): number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    label + ' must be an integer between ' + min + ' and ' + max + '.',
  )
  return value
}
function resource(value: unknown) {
  const key = field(value, resourcePattern, 'resource').toLowerCase()
  check(key !== 'all', 'Select one resource type.')
  return key
}
function name(value: unknown) {
  return field(value, /^[a-zA-Z0-9](?:[a-zA-Z0-9.:_-]*[a-zA-Z0-9])?$/, 'object name')
}
function namespace(p: Params, required = false) {
  if (!required && (p.namespace == null || p.namespace === '')) return ''
  return field(p.namespace, dns, 'namespace', 63)
}
function filters(p: Params) {
  const selector = p.selector
    ? field(p.selector, /^[a-zA-Z0-9_!][a-zA-Z0-9_. /!=(),-]*$/, 'label selector', 2048)
    : ''
  const fieldSelector = p.fieldSelector
    ? field(p.fieldSelector, /^[a-zA-Z0-9_][a-zA-Z0-9_.:/!=,-]*$/, 'field selector', 2048)
    : ''
  return { selector, fieldSelector }
}
function cleanText(s: string) {
  return stripVTControlCharacters(s)
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, MASK)
    .replace(/\b(Bearer|Basic)\s+[^\s,"']+/gi, '$1 ' + MASK)
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, MASK)
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1' + MASK + '@')
    .replace(
      /((?:password|passwd|passphrase|private[-_.]?key|client[-_.]?key(?:-data)?|api[-_.]?key|access[-_.]?key|auth(?:orization)?|secret|cookie|token|kubeconfig)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi,
      '$1' + MASK,
    )
}
function errorText(s: string) {
  return cleanText(s)
    .replace(/(?:\/Users|\/home|\/private|\/tmp|\/var|\/root|\/etc|[a-z]:\\)[^\s"'<>]*/gi, '[local path]')
    .replace(
      /(?:^|\n).*?(?:client-certificate-data|certificate-authority-data|kubeconfig|BEGIN CERTIFICATE).*?(?:\n|$)/gi,
      '\n',
    )
    .trim()
    .slice(0, 600)
}

// Omit field ownership, previous manifests, literal environment values and opaque payloads.
// Never rely on the browser to hide secrets.
function redact(value: any, depth = 0): any {
  if (depth > 60) return MASK
  if (typeof value === 'string') return cleanText(value)
  if (Array.isArray(value)) return value.map((x) => redact(x, depth + 1))
  if (!value || typeof value !== 'object') return value
  if (value.kind === 'Config' && (value.clusters || value.users)) return MASK
  const out: Params = Object.create(null)
  for (const [key, v] of Object.entries(value)) {
    if (dangerousKey.test(key) || key === 'managedFields' || key.endsWith('last-applied-configuration'))
      continue
    if (key === 'metadata' && /^(Secret|ConfigMap)$/i.test(value.kind || '') && v && typeof v === 'object') {
      const { annotations: _annotations, ...metadata } = v as Params
      out[key] = redact(metadata, depth + 1)
    } else if ((key === 'data' || key === 'binaryData') && /^(Secret|ConfigMap)$/i.test(value.kind || '')) {
      out[key] = Object.fromEntries(Object.keys(v || {}).map((k) => [k, MASK]))
    } else if (
      key === 'stringData' ||
      sensitive.test(key) ||
      (key === 'value' && typeof value.name === 'string') ||
      ((key === 'args' || key === 'command') && Array.isArray(v))
    ) {
      out[key] = Array.isArray(v) ? v.map(() => MASK) : MASK
    } else out[key] = redact(v, depth + 1)
  }
  return out
}
function json(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('The cluster returned an invalid JSON response.')
  }
}
function stopProcess(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  proc.kill('SIGTERM')
  setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
  }, 1000).unref()
}
function command(
  tool: 'kubectl' | 'helm',
  args: string[],
  opts: Options = {},
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(tool, args, { shell: false, windowsHide: true })
    const stdout: Buffer[] = [],
      stderr: Buffer[] = []
    let bytes = 0,
      errBytes = 0,
      ended = false
    function fail(reason: string) {
      if (ended) return
      ended = true
      clearTimeout(timer)
      stopProcess(child)
      reject(new Error(reason))
    }
    const timer = setTimeout(
      () => fail(tool + ' timed out. Check connectivity and cluster status.'),
      opts.timeout ?? 30_000,
    )
    const cancel = () => fail('The KubeDeck session closed.')
    signal?.addEventListener('abort', cancel, { once: true })
    child.on('error', () => fail('Could not run ' + tool + '. Check that it is installed and on PATH.'))
    child.stdin.on('error', () => {
      /* A rejected request may close stdin early. */
    })
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > (opts.max ?? 32 * MiB)) fail('Response is too large. Narrow the namespace or selector.')
      else stdout.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (errBytes < 64 * 1024) stderr.push(chunk)
      errBytes += chunk.length
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', cancel)
      if (ended) return
      clearTimeout(timer)
      ended = true
      const output = Buffer.concat(stdout).toString()
      if (code === 0 || (opts.allowNo && code === 1 && /^no\b/i.test(output.trim()))) resolve(output)
      else if (opts.eviction) {
        const reason = Buffer.concat(stderr).toString()
        const message = /disruption budget/i.test(reason)
          ? 'A pod disruption budget blocked eviction. Check healthy replicas before retrying.'
          : /precondition|conflict|notfound|not found/i.test(reason)
            ? 'The pod may have been replaced. Refresh the list and inspect it again.'
            : 'Eviction failed. Check the pod status and your permission to create pod evictions.'
        reject(new Error(message))
      } else if (opts.stdin)
        reject(new Error(tool + ' rejected the submitted document. Check its schema and your permissions.'))
      else reject(new Error(errorText(Buffer.concat(stderr).toString()) || tool + ' exited unsuccessfully.'))
    })
    child.stdin.end(opts.stdin)
  })
}

function helmArgs(args: string[]) {
  const aliases = new Map([
    ['--context', '--kube-context'],
    ['--server', '--kube-apiserver'],
    ['--tls-server-name', '--kube-tls-server-name'],
  ])
  return args.map((arg, i) => (i % 2 === 0 ? aliases.get(arg) || arg : arg))
}

// Read one bounded page directly from the API for high-volume resources. The
// generic kubectl fallback also supports aggregated APIs, aliases and CRDs.
const endpoints = new Map<string, string>()
for (const [api, types] of [
  [
    'api/v1',
    'pods events configmaps secrets services serviceaccounts endpoints persistentvolumeclaims replicationcontrollers resourcequotas limitranges',
  ],
  ['apis/apps/v1', 'deployments daemonsets replicasets statefulsets controllerrevisions'],
  ['apis/batch/v1', 'jobs cronjobs'],
  ['apis/networking.k8s.io/v1', 'ingresses networkpolicies'],
  ['apis/rbac.authorization.k8s.io/v1', 'roles rolebindings'],
  ['apis/discovery.k8s.io/v1', 'endpointslices'],
  ['apis/coordination.k8s.io/v1', 'leases'],
  ['apis/policy/v1', 'poddisruptionbudgets'],
]) {
  for (const type of types.split(' ')) {
    endpoints.set(type, api)
    if (api.startsWith('apis/')) endpoints.set(type + '.' + api.split('/')[1], api)
  }
}
const clusterScopes = new Map<string, string>([
  ['nodes', 'api/v1'],
  ['namespaces', 'api/v1'],
  ['persistentvolumes', 'api/v1'],
  ['storageclasses', 'apis/storage.k8s.io/v1'],
  ['clusterroles', 'apis/rbac.authorization.k8s.io/v1'],
  ['clusterrolebindings', 'apis/rbac.authorization.k8s.io/v1'],
  ['customresourcedefinitions', 'apis/apiextensions.k8s.io/v1'],
  ['ingressclasses', 'apis/networking.k8s.io/v1'],
])
async function list(p: Params, run: Run) {
  const type = resource(p.resource),
    ns = namespace(p)
  const { selector, fieldSelector } = filters(p)
  const limit = integer(p.limit ?? 500, 1, 2000, 'Limit')
  const api = endpoints.get(type) || clusterScopes.get(type)
  let response: any
  if (api) {
    const scope = ns && !clusterScopes.has(type) ? '/namespaces/' + ns : ''
    const query = new URLSearchParams({ limit: String(limit) })
    if (selector) query.set('labelSelector', selector)
    if (fieldSelector) query.set('fieldSelector', fieldSelector)
    if (p.continue) query.set('continue', field(p.continue, /^[^\s]+$/, 'continuation', 8192))
    // Large objects (notably pods with field ownership) can exceed the byte
    // budget even within the row limit. Retry a smaller page, never an unbounded list.
    let pageSize = limit
    for (;;) {
      try {
        response = json(await run(['get', '--raw=/' + api + scope + '/' + type.split('.')[0] + '?' + query]))
        break
      } catch (error) {
        if (
          pageSize <= 50 ||
          !(error instanceof Error) ||
          !error.message.startsWith('Response is too large.')
        )
          throw error
        pageSize = Math.floor(pageSize / 2)
        query.set('limit', String(pageSize))
      }
    }
  } else {
    check(!p.continue, 'Pagination is unavailable for this resource type.')
    response = json(
      await run([
        'get',
        type,
        ...(ns ? ['-n', ns] : ['-A']),
        '-o',
        'json',
        '--chunk-size=250',
        ...(selector ? ['--selector=' + selector] : []),
        ...(fieldSelector ? ['--field-selector=' + fieldSelector] : []),
      ]),
    )
  }
  check(Array.isArray(response.items), 'The cluster did not return a resource list.')
  const next = response.metadata?.continue || ''
  // Raw list members may omit TypeMeta; in particular, SecretList items MUST be masked.
  const kind = String(response.kind || '').replace(/List$/, '')
  const items = response.items.slice(0, limit).map((item: Params) =>
    redact({
      apiVersion: response.apiVersion,
      kind,
      ...item,
      ...(/^(secrets?|configmaps?)(\.|$)/.test(type)
        ? { kind: type.startsWith('secret') ? 'Secret' : 'ConfigMap' }
        : {}),
    }),
  )
  return {
    items,
    truncated: !!next || response.items.length > limit,
    continue: next,
    remainingItemCount: response.metadata?.remainingItemCount,
  }
}

function parseResources(raw: string) {
  const items = []
  for (const line of raw.trim().split(/\r?\n/)) {
    const match = line
      .trim()
      .match(/^(\S+)\s+(?:(\S+)\s+)?(\S+)\s+(true|false)\s+(\S+)(?:\s+(?:\[([^\]]*)\]|(\S+)))?/)
    if (!match) continue
    const [, name, aliases, api, namespaced, kind, verbs] = match
    items.push({
      name,
      kind,
      namespaced: namespaced === 'true',
      shortNames: aliases && aliases !== '<none>' ? aliases.split(',') : [],
      group: api.includes('/') ? api.split('/')[0] : '',
      verbs: (verbs || match[7])?.split(/[\s,]+/).filter(Boolean) || [],
    })
  }
  return { items }
}

const allowedKinds = new Map([
  [
    'v1',
    [
      'Pod',
      'Service',
      'ConfigMap',
      'PersistentVolumeClaim',
      'ReplicationController',
      'ResourceQuota',
      'LimitRange',
    ],
  ],
  ['apps/v1', ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet']],
  ['batch/v1', ['Job', 'CronJob']],
  ['networking.k8s.io/v1', ['Ingress', 'NetworkPolicy']],
  ['autoscaling/v2', ['HorizontalPodAutoscaler']],
  ['policy/v1', ['PodDisruptionBudget']],
])
function readDocument(raw: unknown) {
  check(
    typeof raw === 'string' && raw.length > 0 && Buffer.byteLength(raw) <= MiB,
    'Provide one YAML document up to 1 MiB.',
  )
  check(
    !raw.includes(MASK) && !/-----BEGIN [^-]*PRIVATE KEY-----/.test(raw),
    'Remove redacted fields and sensitive values before submitting.',
  )
  let obj: Params
  try {
    const doc = parseDocument(raw, { prettyErrors: false, strict: true, uniqueKeys: true, version: '1.2' })
    if (doc.errors.length || doc.warnings.length) throw new Error()
    obj = doc.toJS({ maxAliasCount: 0 })
  } catch {
    throw new Error('Provide a single valid YAML document without duplicate keys, aliases or custom tags.')
  }
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Expected a YAML mapping.')
  function inspect(x: any, depth: number) {
    check(depth < 50, 'YAML nesting limit exceeded.')
    if (typeof x === 'string') {
      check(
        !x.includes(MASK) &&
          !/-----BEGIN [^-]*PRIVATE KEY-----|(?:^|\n)\s*(?:current-context|client-key-data|clusters):/i.test(
            x,
          ),
        'Sensitive values and kubeconfig content are not supported.',
      )
    }
    if (!x || typeof x !== 'object') return
    if (x.kind === 'Config' || x.kind === 'Secret' || (x.clusters && (x.contexts || x.users))) {
      throw new Error('Secrets and kubeconfig files are not supported.')
    }
    if (typeof x.name === 'string' && sensitive.test(x.name) && x.value != null) {
      throw new Error('Use a secret reference instead of a literal credential.')
    }
    for (const [k, v] of Object.entries(x)) {
      check(
        !dangerousKey.test(k) &&
          !/^(?:current-context|client-key-data|client-certificate-data|certificate-authority-data|stringData|last-applied-configuration|kubectl.kubernetes.io\/last-applied-configuration)$/i.test(
            k,
          ),
        'Unsupported credential or metadata field in YAML.',
      )
      check(
        !sensitive.test(k) || (k === 'secret' && v && typeof v === 'object' && 'secretName' in v),
        'Use references instead of embedding credentials.',
      )
      if (
        ['hostPath', 'hostPort', 'procMount', 'nodeName', 'externalIPs', 'externalName', 'nodePort'].includes(
          k,
        ) ||
        ([
          'privileged',
          'allowPrivilegeEscalation',
          'hostNetwork',
          'hostIPC',
          'hostPID',
          'shareProcessNamespace',
        ].includes(k) &&
          v !== false) ||
        (k === 'runAsUser' && Number(v) === 0) ||
        (k === 'capabilities' && x.capabilities?.add?.length) ||
        (k === 'type' && ['Unconfined', 'ExternalName', 'NodePort', 'LoadBalancer'].includes(String(v)))
      ) {
        throw new Error('Privileged, host-level and externally exposed settings are not supported.')
      }
      inspect(v, depth + 1)
    }
  }
  inspect(obj, 0)
  return obj
}
function manifest(p: Params) {
  const obj = readDocument(p.yaml)
  check(
    allowedKinds.get(obj.apiVersion)?.includes(obj.kind),
    'Choose a supported namespaced workload, service or configuration kind.',
  )
  if (p.resource) {
    const type = resource(p.resource)
    const kind = obj.kind.toLowerCase()
    const plural =
      kind === 'ingress' ? 'ingresses' : kind === 'networkpolicy' ? 'networkpolicies' : kind + 's'
    const group = obj.apiVersion.includes('/') ? '.' + obj.apiVersion.split('/')[0] : ''
    check(
      type === plural || type === plural + group,
      'The manifest kind does not match the selected resource.',
    )
  }
  const meta = obj.metadata
  check(meta && typeof meta === 'object' && !Array.isArray(meta), 'Manifest metadata is required.')
  const objectName = name(meta.name)
  check(!p.name || name(p.name) === objectName, 'The manifest name does not match the selection.')
  const ns = namespace({ namespace: p.namespace || meta.namespace }, true)
  check(
    meta.namespace == null || meta.namespace === ns,
    'The manifest namespace does not match the selection.',
  )
  check(
    !meta.ownerReferences && !meta.finalizers && !meta.generateName && !meta.deletionTimestamp,
    'Generated or controller-owned objects cannot be applied here.',
  )
  meta.namespace = ns
  for (const field of ['managedFields', 'creationTimestamp', 'uid', 'generation', 'selfLink'])
    delete meta[field]
  delete obj.status
  // Forward only the exact parsed object. A second YAML parser must never reinterpret user input.
  return { ns, stdin: JSON.stringify(obj) }
}

type Forward = {
  id: string
  resource: string
  name: string
  namespace: string
  localPort: number
  remotePort: number
}
const tunnels = new Map<string, { owner: string; info: Forward; child: ChildProcess }>()
export function stopForwards() {
  for (const tunnel of tunnels.values()) stopProcess(tunnel.child)
  tunnels.clear()
}
function startForward(owner: string, info: Forward, args: string[]) {
  check(tunnels.size < 16, 'Too many active port forwards.')
  check(
    ![...tunnels.values()].some((t) => t.info.localPort === info.localPort),
    'That local port is already in use.',
  )
  return new Promise<Forward>((resolve, reject) => {
    const child = spawn(
      'kubectl',
      [
        ...args,
        'port-forward',
        '--address=127.0.0.1',
        '--pod-running-timeout=12s',
        '-n',
        info.namespace,
        info.resource + '/' + info.name,
        info.localPort + ':' + info.remotePort,
      ],
      { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    tunnels.set(info.id, { owner, info, child })
    let ready = false,
      log = '',
      error = ''
    function fail(message: string) {
      clearTimeout(timer)
      tunnels.delete(info.id)
      stopProcess(child)
      if (!ready) reject(new Error(message))
    }
    const timer = setTimeout(() => fail('Timed out starting the port forward.'), 20_000)
    child.on('error', () => fail('Unable to start kubectl port-forward.'))
    child.on('close', () =>
      fail(errorText(error) || 'Port forward closed. Verify the selected pod and port.'),
    )
    child.stderr.on('data', (chunk) => {
      error = (error + chunk).slice(-2000)
    })
    child.stdout.on('data', (chunk) => {
      if (ready || !tunnels.has(info.id)) return
      log = (log + chunk).slice(-2000)
      if (log.includes('Forwarding from 127.0.0.1:' + info.localPort + ' ->')) {
        ready = true
        clearTimeout(timer)
        resolve(info)
      }
    })
  })
}

const writes = new Set([
  'apply',
  'scale',
  'restart',
  'evict',
  'nodeConnect',
  'pauseRollout',
  'resumeRollout',
  'suspendSchedule',
  'resumeSchedule',
  'delete',
  'cordon',
  'uncordon',
  'drain',
  'rollback',
  'exec',
  'helmRollback',
  'helmInstall',
  'helmUpgrade',
  'helmUninstall',
])
async function helm(action: string, p: Params, run: Run) {
  const ns = namespace(p, action !== 'helm')
  const scope = ns ? ['-n', ns] : ['--all-namespaces']
  const execute = (args: string[], opts?: Options) => run([...args, ...scope], opts, true)
  if (action === 'helm') {
    const rows = json(await execute(['list', '--all', '--max', '1000', '-o', 'json']))
    return { items: Array.isArray(rows) ? redact(rows) : [] }
  }
  const release = field(p.name, resourcePattern, 'release name', 53)
  if (action === 'helmHistory') {
    const items = redact(json(await execute(['history', release, '-o', 'json'])))
    return { items, text: stringify(items) }
  }
  if (action === 'helmValues') {
    const values = redact(json(await execute(['get', 'values', release, '-o', 'json'])))
    return { text: stringify(values ?? {}) }
  }
  const opts: Options = { timeout: 135_000, max: 2 * MiB }
  let args: string[]
  if (action === 'helmRollback') {
    args = ['rollback', release, String(integer(p.revision, 1, 1_000_000, 'Revision'))]
  } else if (action === 'helmUninstall') {
    args = ['uninstall', release]
  } else {
    check(action === 'helmInstall' || action === 'helmUpgrade', 'Unsupported chart operation.')
    const chart = field(
      p.chart,
      /^[a-zA-Z0-9][a-zA-Z0-9_-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/,
      'chart (use repo/chart)',
    )
    check(
      !chart.includes('..') && !existsSync(chart),
      'Select a chart from a configured repository, not a local path.',
    )
    args = [action === 'helmInstall' ? 'install' : 'upgrade', release, chart]
    if (p.version)
      args.push(
        '--version',
        field(p.version, /^v?\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]+)?$/, 'chart version', 100),
      )
    if (p.values) {
      opts.stdin = JSON.stringify(readDocument(p.values))
      args.push('--values', '-')
    }
  }
  // Release notes can contain generated passwords. Return a fixed receipt instead.
  await execute([...args, '--timeout=2m'], opts)
  return { text: 'Helm ' + args[0] + ' completed for ' + release + '.' }
}

async function dispatch(
  id: string,
  action: string,
  p: Params,
  allowWrites: boolean,
  run: Run,
  flags: () => Promise<string[]>,
  terminal: typeof nodeTerminal & { target?: string } = nodeTerminal,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (writes.has(action)) {
    check(allowWrites, 'Writes are disabled for this connection.')
    check(name(p.name) === p.confirm, 'Confirm by entering the exact object name.')
  }
  if (action === 'nodeLogs' || action === 'nodeAccess' || action === 'nodeConnect') {
    check(p.resource === 'nodes' && !p.namespace, 'Select a node.')
    const node = field(p.name, /^[a-z0-9.-]+$/, 'node name')
    check(
      node.split('.').every((label) => label.length <= 63 && dns.test(label)),
      'Invalid node name.',
    )
    check(!Object.hasOwn(p, 'alias'), 'SSH aliases must come from the local mapping.')
    if (action === 'nodeLogs') {
      check(
        ['kubelet', 'containerd', 'kube-proxy', 'crio'].includes(p.service),
        'Select a supported node service.',
      )
      check([100, 250, 500, 1000].includes(p.tail), 'Select a supported node log line count.')
      const path = '/api/v1/nodes/' + node + '/proxy/logs/?query=' + p.service + '&tailLines=' + p.tail
      try {
        const output = await run(['get', '--raw=' + path], { timeout: 18000, max: 2 * MiB })
        // Older kubelets can return an HTML directory listing instead of the requested service.
        if (/^\s*<(?:!doctype|html|head|pre|a\s)/i.test(output)) throw new Error('Unsupported log query.')
        return { text: cleanText(output) }
      } catch (error) {
        const reason = error instanceof Error ? error.message : ''
        if (reason === 'Unsupported log query.')
          throw new Error(
            'The node returned a directory instead of service logs. Check kubelet system log query support.',
          )
        if (/forbidden|unauthorized|permission denied/i.test(reason))
          throw new Error('Access denied. Your current identity cannot read node logs through nodes/proxy.')
        if (/too large|timed out/i.test(reason))
          throw new Error('This log request reached the time or size limit. Try fewer lines.')
        throw new Error(
          'Node logs are unavailable. Check kubelet system log query support and access to nodes/proxy.',
        )
      }
    }
    const alias = await terminal.aliasFor(id, node)
    if (action === 'nodeAccess')
      return { alias, canOpen: Boolean(alias && allowWrites && terminal.supported) }
    check(alias, 'Add an SSH alias for this context and node to the local mapping first.')
    check(p.expectedAlias === alias, 'The SSH mapping changed. Reopen the node and confirm again.')
    const uid = field(p.uid, /^[a-zA-Z0-9][-a-zA-Z0-9]*$/, 'node UID')
    const current = json(await run(['get', 'nodes/' + node, '-o', 'json'], { timeout: 15000, max: 4 * MiB }))
    check(
      current?.kind === 'Node' && current.metadata?.name === node && current.metadata?.uid === uid,
      'This node changed. Refresh the list and inspect it again.',
    )
    if (!terminal.supported) return { text: 'Copy the SSH command and run it in your local terminal.' }
    // A mapping edited during the identity check needs a fresh confirmation.
    check(
      alias === (await terminal.aliasFor(id, node)),
      'The SSH mapping changed. Reopen the node and confirm again.',
    )
    signal?.throwIfAborted()
    await terminal.open(alias)
    return { text: 'SSH requested in ' + (terminal.target ?? 'Terminal') + '. Check the connection there.' }
  }
  if (action === 'forwards')
    return { items: [...tunnels.values()].filter((t) => t.owner === id).map((t) => t.info) }
  if (action === 'stopForward') {
    const entry = tunnels.get(p.id)
    check(entry && entry.owner === id, 'Port forward not found.')
    tunnels.delete(p.id)
    stopProcess(entry.child)
    return { text: 'Port forward stopped.' }
  }
  if (action === 'forward') {
    const type = resource(p.resource)
    check(
      /^(pods?|po|services?|svc|deployments?(\.apps)?|deploy)$/.test(type),
      'Choose a pod, service or deployment.',
    )
    const info = {
      id: randomUUID(),
      name: name(p.name),
      namespace: namespace(p, true),
      resource: type,
      localPort: integer(p.localPort, 1024, 65535, 'Local port'),
      remotePort: integer(p.remotePort, 1, 65535, 'Remote port'),
    }
    const connection = await flags()
    signal?.throwIfAborted()
    return startForward(id, info, connection)
  }
  if (action === 'helmCharts') {
    // Search only the local repository index, without preparing a cluster connection.
    const charts = json(await command('helm', ['search', 'repo', '-o', 'json'], {}, signal))
    return { items: Array.isArray(charts) ? redact(charts) : [] }
  }
  if (action.startsWith('helm')) return helm(action, p, run)
  if (action === 'connect') {
    const v = json(await run(['get', '--raw=/version'], { max: MiB }))
    check(typeof v.gitVersion === 'string', 'The server did not return a Kubernetes version.')
    return { version: cleanText(v.gitVersion) }
  }
  if (action === 'list') return list(p, run)
  if (action === 'resources')
    return parseResources(await run(['api-resources', '--verbs=list', '--no-headers', '-o', 'wide']))
  if (action === 'metrics') {
    const ns = namespace(p)
    const read = async (path: string) => {
      const doc = json(await run(['get', '--raw=/apis/metrics.k8s.io/v1beta1/' + path]))
      check(Array.isArray(doc.items), 'The metrics API returned an invalid response.')
      return redact(doc.items)
    }
    const podPath = (ns ? 'namespaces/' + ns + '/' : '') + 'pods'
    if (p.resource) {
      check(p.resource === 'pods' || p.resource === 'nodes', 'Metrics support pods and nodes.')
      const target = p.name ? name(p.name) : ''
      const items: Params[] = await read(p.resource === 'nodes' ? 'nodes' : podPath)
      return { items: target ? items.filter((row) => row.metadata?.name === target) : items }
    }
    const [nodes, pods] = await Promise.allSettled([read('nodes'), read(podPath)])
    if (nodes.status === 'rejected' && pods.status === 'rejected') throw pods.reason
    return {
      nodes: nodes.status === 'fulfilled' ? nodes.value : [],
      pods: pods.status === 'fulfilled' ? pods.value : [],
      partial: nodes.status === 'rejected' || pods.status === 'rejected',
    }
  }
  if (action === 'apply' || action === 'dryRun') {
    const { ns, stdin } = manifest(p)
    const args = ['apply', '-n', ns, '-f', '-', '--validate=strict']
    if (action === 'dryRun') args.push('--dry-run=server')
    return { text: cleanText(await run(args, { stdin, timeout: 45_000 })) }
  }
  const ns = namespace(p),
    scope = ns ? ['-n', ns] : []
  if (action === 'permissions') return { text: cleanText(await run(['auth', 'can-i', '--list', ...scope])) }
  if (action === 'canI') {
    const verb = field(p.verb, /^[a-z]+$/, 'verb', 32)
    const target = resource(p.resource) + (p.name ? '/' + name(p.name) : '')
    const sub = p.subresource ? ['--subresource=' + field(p.subresource, dns, 'subresource', 63)] : []
    const text = cleanText(
      await run(['auth', 'can-i', verb, target, ...sub, ...(p.allNamespaces === true ? ['-A'] : scope)], {
        allowNo: true,
      }),
    )
    return { allowed: /^yes\b/i.test(text.trim()), text }
  }
  if (action === 'logs' || action === 'exec') {
    const pod = name(p.name)
    const container = p.container ? ['-c', field(p.container, dns, 'container', 63)] : []
    namespace(p, true)
    if (action === 'logs') {
      const args = [
        'logs',
        pod,
        ...scope,
        ...container,
        '--tail=' + integer(p.tail ?? 250, 1, 5000, 'Tail'),
        '--limit-bytes=2097152',
      ]
      if (p.previous === true) args.push('--previous')
      if (p.timestamps === true) args.push('--timestamps')
      if (p.since) args.push('--since=' + field(p.since, /^(?:\d{1,6}[hms]){1,3}$/, 'time period', 21))
      return { text: cleanText(await run(args, { max: 3 * MiB })) }
    }
    check(
      Array.isArray(p.command) &&
        p.command.length > 0 &&
        p.command.length <= 128 &&
        p.command.every((a: unknown) => typeof a === 'string' && a.length <= 4096 && !a.includes('\0')) &&
        /^[^\s-]/.test(p.command[0]),
      'Exec requires a command and a bounded array of arguments.',
    )
    // Arguments after "--" are passed directly to the container, never to a local shell.
    return {
      text: cleanText(await run(['exec', pod, ...scope, ...container, '--', ...p.command], { max: 2 * MiB })),
    }
  }
  if (['cordon', 'uncordon', 'drain'].includes(action)) {
    check(!p.resource || /^(node|nodes|no)$/.test(resource(p.resource)), 'Select a node.')
    const args = [action, name(p.name)]
    if (action === 'drain') args.push('--ignore-daemonsets', '--timeout=2m')
    return { text: cleanText(await run(args, { timeout: action === 'drain' ? 135_000 : 30_000 })) }
  }
  const type = resource(p.resource),
    objectName = name(p.name)
  const target = type + '/' + objectName
  if (action === 'get' || action === 'describe') {
    const object = redact(json(await run(['get', target, ...scope, '-o', 'json'])))
    if (action === 'get') return object
    // Use structured data rather than leaking literal environment values from kubectl describe.
    let events = 'No recent events.'
    if (object?.metadata?.uid) {
      try {
        const result = await list(
          {
            resource: 'events',
            namespace: object.metadata.namespace || ns,
            fieldSelector: 'involvedObject.uid=' + object.metadata.uid,
            limit: 50,
          },
          run,
        )
        if (result.items.length)
          events = result.items
            .map((e: Params) =>
              [e.lastTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp, e.type, e.reason, e.message]
                .filter(Boolean)
                .join('  '),
            )
            .join('\n')
      } catch {
        events = 'Events unavailable for this object.'
      }
    }
    return { text: stringify(object, { lineWidth: 120 }) + '\nEvents\n' + events }
  }
  if (action === 'evict') {
    check(/^(pods?|po)$/.test(type), 'Select a pod.')
    namespace(p, true)
    check(
      /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/.test(objectName),
      'Invalid pod name.',
    )
    const uid = field(p.uid, /^[a-zA-Z0-9][-a-zA-Z0-9]*$/, 'pod UID')
    // Bind the eviction to the inspected pod, even if its name has been reused.
    // The eviction API enforces disruption budgets. Never fall back to deletion.
    const stdin = JSON.stringify({
      apiVersion: 'policy/v1',
      kind: 'Eviction',
      metadata: { name: objectName, namespace: ns },
      deleteOptions: { preconditions: { uid } },
    })
    await run(['create', '--raw=/api/v1/namespaces/' + ns + '/pods/' + objectName + '/eviction', '-f', '-'], {
      stdin,
      eviction: true,
    })
    return { text: 'Eviction accepted for ' + objectName + '.' }
  }
  if (action === 'pauseRollout' || action === 'resumeRollout') {
    check(/^(deployments?|deploy)(\.apps)?$/.test(type), 'Select a deployment.')
    namespace(p, true)
    const operation = action === 'pauseRollout' ? 'pause' : 'resume'
    return { text: cleanText(await run(['rollout', operation, target, ...scope])) }
  }
  if (action === 'suspendSchedule' || action === 'resumeSchedule') {
    check(/^(cronjobs?|cj)(\.batch)?$/.test(type), 'Select a CronJob.')
    namespace(p, true)
    const patch = JSON.stringify({ spec: { suspend: action === 'suspendSchedule' } })
    return { text: cleanText(await run(['patch', target, ...scope, '--type=merge', '-p', patch])) }
  }
  if (action === 'delete') {
    check(
      ns ||
        clusterScopes.has(type) ||
        /^(clusterroles?|clusterrolebindings?|storageclasses|customresourcedefinitions|ingressclasses)\.[a-z0-9.-]+$/.test(
          type,
        ),
      'Select an explicit namespace or a supported cluster-scoped resource.',
    )
    return { text: cleanText(await run(['delete', target, ...scope, '--wait=false'])) }
  }
  const rollout = /^(deployments?|deploy|statefulsets?|sts|daemonsets?|ds)(\.apps)?$/.test(type)
  if (action === 'scale') {
    check(
      /^(deployments?|deploy|statefulsets?|sts|replicasets?|rs)(\.apps)?$|^(replicationcontrollers?|rc)$/.test(
        type,
      ),
      'Select a scalable workload.',
    )
    namespace(p, true)
    return {
      text: cleanText(
        await run(['scale', target, ...scope, '--replicas=' + integer(p.replicas, 0, 10000, 'Replicas')]),
      ),
    }
  }
  if (action === 'rolloutHistory' || action === 'restart' || action === 'rollback') {
    check(rollout, 'Select a deployment, daemon set or stateful set.')
    namespace(p, true)
    const subcommand = action === 'restart' ? 'restart' : action === 'rollback' ? 'undo' : 'history'
    const args = ['rollout', subcommand, target, ...scope]
    if (action === 'rollback') args.push('--to-revision=' + integer(p.revision, 1, 1_000_000, 'Revision'))
    return { text: cleanText(await run(args)) }
  }
  throw new Error('Unsupported cluster action.')
}

export async function kube(
  id: string,
  action: string,
  p: Params,
  allowWrites: boolean,
  openSsh?: (alias: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<any> {
  let prepared: Promise<void> | undefined
  async function flags() {
    signal?.throwIfAborted()
    await (prepared ??= prepare(id))
    signal?.throwIfAborted()
    return kubectlArgs(id)
  }
  const run: Run = async (args, opts, useHelm) => {
    const connection = await flags()
    return command(
      useHelm ? 'helm' : 'kubectl',
      [...(useHelm ? helmArgs(connection) : connection), ...args],
      opts,
      signal,
    )
  }
  // The host controls terminal creation. The selected alias and identity checks remain local to dispatch.
  const terminal = openSsh
    ? { ...nodeTerminal, supported: true, open: openSsh, target: 'the VS Code terminal' }
    : nodeTerminal
  const result = await dispatch(id, action, p, allowWrites, run, flags, terminal, signal)
  if (action === 'list' || action === 'get') {
    if (p.output === 'yaml') return { text: stringify(result, { lineWidth: 120 }) }
    if (p.output === 'json') return { text: JSON.stringify(result, null, 2) }
  }
  return result
}

// Unit tests exercise the same validated dispatch paths with an in-memory CLI double.
export const kubeTest = { dispatch, helmArgs, errorText, parseResources, redact }
