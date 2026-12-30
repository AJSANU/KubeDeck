import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { createConnection, createServer, isIP } from 'node:net'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseDocument } from 'yaml'

export type Cluster = {
  id: string
  name: string
  context: string
  source: string
  multiContext?: boolean
  provider: 'OKE' | 'OMK' | 'Kubernetes'
  region: string
  environment: string
  namespace: string
  auth: string
  localPort?: number
  connection: 'direct' | 'loopback' | 'ssh'
}

type Obj = Record<string, unknown>
type Forward = { jump: string; host: string; port: number; tlsServerName: string }
type Entry = {
  cluster: Cluster
  file: string
  digest: string
  server: URL
  tlsServerName: string
  aliasIdentity?: string
  forward?: Forward
  blocked?: string
}
type Running = { child: ChildProcess; port: number; key: string; ready: boolean }

let entries = new Map<string, Entry>()
let explicitCatalog = false
const tunnels = new Map<string, Running>()
const pending = new Map<string, Promise<void>>()
const localAliases = new Map<string, string>()
const maxBytes = 4 * 1024 * 1024
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const contextChanged = 'Kubeconfig changed or disappeared. Refresh the cluster list and reconnect.'
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const object = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const expand = (path: string) => resolve(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path)
const paths = (value?: string) => (value || '').split(delimiter).filter(Boolean).map(expand)

function index(items: unknown, key: string): Map<string, Obj> {
  const result = new Map<string, Obj>()
  if (Array.isArray(items)) {
    for (const item of items) {
      const row = object(item)
      const name = text(row.name)
      // Reject ambiguous references instead of inspecting one entry and running another.
      if (!name || result.has(name) || /[\u0000-\u001f]/.test(name)) throw new Error('Invalid name')
      result.set(name, object(row[key]))
    }
  }
  return result
}

async function configFiles(extra: string[], explicitOnly: boolean) {
  const candidates = new Set<string>()
  // No recursion into caches, backups, credentials directories or unrelated projects.
  const defaults = explicitOnly ? [] : [join(homedir(), '.kube'), ...paths(process.env.KUBECONFIG)]
  for (const path of [...defaults, ...extra.map(expand)]) {
    try {
      if ((await stat(path)).isDirectory()) {
        // Editor file picks must not turn into directory scans on a later refresh.
        if (explicitOnly) continue
        for (const item of await readdir(path, { withFileTypes: true })) {
          if (!item.isFile() && !(item.isSymbolicLink() && item.name === 'config')) continue
          if (
            /^\.|~$|(?:^|[._-])(?:bak|backup|orig|old|tmp|swp)(?:[._-]|$)|\.(?:sh|py|crt|pem|key|log|zip|gz)$/i.test(
              item.name,
            )
          )
            continue
          candidates.add(join(path, item.name))
        }
      } else candidates.add(path)
    } catch {
      /* A removed file must not hide the other contexts. */
    }
  }
  const files = new Set<string>()
  for (const path of [...candidates].sort()) {
    try {
      const info = await stat(path)
      if (info.isFile() && info.size > 0 && info.size <= maxBytes) files.add(await realpath(path))
    } catch {
      /* Ignore broken links and unreadable paths. */
    }
  }
  return [...files].sort()
}

function region(args: string[], label: string) {
  const i = args.indexOf('--region')
  const flag = i >= 0 ? args[i + 1] : args.find((v) => v.startsWith('--region='))?.slice(9)
  if (flag && /^[a-z][a-z0-9-]{1,50}$/.test(flag)) return flag
  return label.match(/(?:^|[_. -])([a-z]{2}-[a-z]+(?:-[a-z]+)*-\d+)(?:$|[_. -])/i)?.[1]?.toLowerCase() || ''
}

function environment(label: string) {
  const value =
    label
      .toLowerCase()
      .match(
        /(?:^|[_. -])(pre[-_]?prod|production|prod|ppe|stage|staging|beta|alpha|dev|development|qa|test|int|integration|uat|sandbox)(?:$|[_. -])/i,
      )?.[1] || ''
  return value
    .replace(/^pre[-_]?prod$/, 'preprod')
    .replace(/^production$/, 'prod')
    .replace(/^development$/, 'dev')
}

// Kubeconfig exec plugins run as the desktop user. A basename alone is not a trust boundary.
function knownCli(command: string, file: string, omk: boolean) {
  if (command === 'oci' || (process.platform === 'win32' && command === 'oci.exe')) return true
  if (!isAbsolute(command) || !/^oci(?:\.exe)?$/i.test(basename(command))) return false
  try {
    const binary = realpathSync(command)
    for (const dir of paths(process.env.PATH)) {
      try {
        if (realpathSync(join(dir, basename(command))) === binary) return true
      } catch {
        /* Not on this path. */
      }
    }
    // Managed namespaces can use an isolated installation of the CLI. Only accept
    // a private, user-owned default config and its installed, user-owned CLI.
    if (!omk || !process.getuid || dirname(file) !== join(homedir(), '.kube')) return false
    const uid = process.getuid()
    const cfg = statSync(file)
    const executable = statSync(binary)
    const venv = dirname(dirname(binary))
    if (
      cfg.uid !== uid ||
      (cfg.mode & 0o077) !== 0 ||
      executable.uid !== uid ||
      (executable.mode & 0o022) !== 0 ||
      !binary.startsWith(homedir() + '/') ||
      !binary.endsWith('/bin/oci') ||
      !statSync(join(venv, 'pyvenv.cfg')).isFile()
    )
      return false
    // Match the installed console entry point, never an arbitrary executable named oci.
    if (executable.size > 4096 || statSync(venv).uid !== uid || (statSync(venv).mode & 0o022) !== 0)
      return false
    const [shebang, ...script] = readFileSync(binary, 'utf8').trim().split(/\r?\n/)
    if (
      !shebang.startsWith('#!' + venv + '/bin/python') ||
      !/^python(?:\d+(?:\.\d+)?)?$/.test(basename(shebang))
    )
      return false
    return (
      script
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'))
        .join('\n') ===
      [
        'import sys',
        'from oci_cli.cli import cli',
        "if __name__ == '__main__':",
        "sys.argv[0] = sys.argv[0].removesuffix('.exe')",
        'sys.exit(cli())',
      ].join('\n')
    )
  } catch {
    return false
  }
}

function safeTokenHelper(exec: Obj, args: string[], file: string, omk: boolean) {
  if (!knownCli(text(exec.command), file, omk) || args.slice(0, 3).join(' ') !== 'ce cluster generate-token')
    return false
  if (
    exec.env != null &&
    (!Array.isArray(exec.env) || exec.env.some((e) => !/^no_proxy$/i.test(text(object(e).name))))
  )
    return false
  const seen = new Set<string>()
  for (let i = 3; i < args.length; i++) {
    const [flag, inline, extra] = args[i].split('=', 3)
    if (extra != null) return false
    const value = inline ?? args[++i]
    if (
      seen.has(flag) ||
      !['--cluster-id', '--region', '--profile', '--auth'].includes(flag) ||
      !value ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]*$/.test(value)
    )
      return false
    seen.add(flag)
  }
  return seen.has('--cluster-id') && seen.has('--region')
}

function helperOption(args: string[], option: string) {
  const index = args.indexOf(option)
  return index < 0 ? args.find((v) => v.startsWith(option + '='))?.slice(option.length + 1) : args[index + 1]
}

// Only mutually trusted, explicitly selected contexts can share a verified local route.
// The complete helper arguments include the identity, region and credential profile.
// The peer supplies a loopback endpoint only. The original credentials and CA remain in force.
function editorRouteKey(user: Obj, target: Obj, server: URL, args: string[]) {
  const exec = object(user.exec)
  const program = basename(text(exec.command))
  const ca = text(target['certificate-authority-data']).trim()
  if (
    !program ||
    !ca ||
    Object.keys(user).some((key) => key !== 'exec') ||
    server.protocol !== 'https:' ||
    server.pathname !== '/' ||
    server.search ||
    server.hash ||
    target['proxy-url'] ||
    target['certificate-authority'] ||
    target['insecure-skip-tls-verify']
  )
    return
  for (const flag of ['--cluster-id', '--region']) {
    const value = helperOption(args, flag)
    if (
      !value ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,511}$/.test(value) ||
      args.filter((arg) => arg === flag || arg.startsWith(flag + '=')).length !== 1
    )
      return
  }
  return hash(JSON.stringify([program, args, exec.env ?? [], ca]))
}

// Only the standalone builds recognize managed CLI installations and peer routes.
function managedContext(file: string, label: string, args: string[], user: Obj, target: Obj, server: URL) {
  const exec = object(user.exec)
  const omk =
    /(?:^|[-_. ])omk(?:$|[-_. ])/i.test(label) || args.some((arg) => /^ocid1\.clusternamespace\./i.test(arg))
  const oke =
    /(?:^|[-_. ])oke(?:$|[-_. ])/i.test(label) ||
    args.some((arg) => /^ocid1\.cluster\./i.test(arg)) ||
    args.slice(0, 3).join(' ') === 'ce cluster generate-token'
  const safeOci = !!user.exec && !user['auth-provider'] && safeTokenHelper(exec, args, file, omk)
  const provider: Cluster['provider'] = omk ? 'OMK' : oke ? 'OKE' : 'Kubernetes'
  let aliasIdentity: string | undefined
  // A filename, context name or shared local port cannot establish cluster identity.
  // Keep a private fingerprint of the exact CLI identity and embedded trust anchor.
  const clusterId = helperOption(args, '--cluster-id')
  const cliRegion = helperOption(args, '--region')
  const ca = text(target['certificate-authority-data'])
  if (
    safeOci &&
    provider === 'OKE' &&
    Object.keys(user).every((key) => key === 'exec') &&
    clusterId &&
    /^ocid1\.cluster\.[A-Za-z0-9.-]+$/.test(clusterId) &&
    cliRegion &&
    /^[a-z][a-z0-9-]{1,50}$/.test(cliRegion) &&
    ca.trim() &&
    server.protocol === 'https:' &&
    server.pathname === '/' &&
    !target['proxy-url'] &&
    !target['certificate-authority'] &&
    !target['insecure-skip-tls-verify']
  ) {
    aliasIdentity = hash(JSON.stringify([clusterId, cliRegion, ca]))
  }
  return {
    provider,
    aliasIdentity,
    trustedHelper: safeOci,
    auth: args.includes('security_token') ? 'Local session' : 'Local CLI',
  }
}

function descriptor(
  file: string,
  digest: string,
  context: string,
  ctx: Obj,
  target: Obj,
  user: Obj,
  approvedDigest?: string,
): Entry | undefined {
  const server = new URL(text(target.server))
  const local = localHosts.has(server.hostname)
  if (
    (server.protocol !== 'https:' && !(local && server.protocol === 'http:')) ||
    server.username ||
    server.password ||
    server.search ||
    server.hash
  )
    return
  const source = basename(file)
  const exec = object(user.exec)
  const args = Array.isArray(exec.args) ? exec.args.map(text) : []
  const label = [source, context, text(ctx.cluster)].join(' ')
  // The editor has no implicit provider trust. Only explicitly reviewed plugins may run.
  const managed =
    process.env.KUBEDECK_EDITOR === 'true'
      ? undefined
      : managedContext(file, label, args, user, target, server)
  const external = !!user.exec || !!user['auth-provider']
  const trusted = paths(process.env.KUBEDECK_TRUSTED_CONFIGS).includes(file) || approvedDigest === digest
  const auth = managed?.trustedHelper
    ? managed.auth
    : external
      ? 'Credential plugin'
      : user['client-certificate-data'] || user['client-certificate']
        ? 'Certificate'
        : user.token || user.tokenFile
          ? 'Token'
          : user.username
            ? 'Basic'
            : 'Default'
  const cluster: Cluster = {
    id: hash(file + '\0' + context).slice(0, 24),
    name: /^context-[a-z0-9]+$/i.test(context) && source !== 'config' ? source : context,
    context,
    source,
    provider: managed?.provider ?? 'Kubernetes',
    region: region(args, label),
    environment: environment(label),
    namespace: text(ctx.namespace) || 'default',
    auth,
    connection: local ? 'loopback' : 'direct',
    ...(local ? { localPort: Number(server.port || (server.protocol === 'https:' ? 443 : 80)) } : {}),
  }
  const entry: Entry = { cluster, file, digest, server, tlsServerName: text(target['tls-server-name']) }
  if (managed?.aliasIdentity) entry.aliasIdentity = managed.aliasIdentity
  if (process.env.KUBEDECK_EDITOR === 'true' && trusted && user.exec && !user['auth-provider'])
    entry.aliasIdentity = editorRouteKey(user, target, server, args)
  if (external && !managed?.trustedHelper && !trusted)
    entry.blocked =
      process.env.KUBEDECK_EDITOR === 'true'
        ? 'Credential plugin blocked. Review this file, then use Add Local Kubeconfig again to allow its helpers for this tab.'
        : 'Credential plugin blocked. Review this kubeconfig locally before adding its absolute path to KUBEDECK_TRUSTED_CONFIGS.'
  if (
    process.env.KUBEDECK_EDITOR === 'true'
      ? (target['insecure-skip-tls-verify'] ?? false) !== false
      : !trusted && target['insecure-skip-tls-verify'] === true
  )
    entry.blocked =
      'This context disables certificate verification. Configure a trusted certificate before connecting.'
  return entry
}

const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const host = (v: string) => v.length <= 253 && (isIP(v) > 0 || hostPattern.test(v))
const routeKey = (entry: Entry) => hash(JSON.stringify([entry.digest, entry.forward]))

async function configureRoutes(found: Map<string, Entry>) {
  const path = process.env.KUBEDECK_TUNNELS
  if (!path) return
  let routes: Obj
  try {
    const info = await stat(expand(path))
    if (!info.isFile() || info.size > maxBytes) throw new Error()
    routes = object(JSON.parse(await readFile(expand(path), 'utf8')))
  } catch {
    throw new Error('Cannot read the local tunnel mapping. Check KUBEDECK_TUNNELS and its JSON format.')
  }
  const all = [...found.values()]
  for (const item of all) {
    const c = item.cluster
    const short = (v: Cluster) => v.source + ':' + v.context
    const key = [c.id, short(c), c.context].find((k) => Object.hasOwn(routes, k))
    if (!key) continue
    if (
      key !== c.id &&
      all.filter((e) => short(e.cluster) === key || e.cluster.context === key).length !== 1
    ) {
      item.blocked = 'Ambiguous tunnel mapping. Use the unique cluster ID as the mapping key.'
      continue
    }
    const route = object(routes[key])
    const jump = text(route.jump)
    const target = text(route.host)
    const port = route.port ?? 6443
    const tlsServerName =
      text(route.tlsServerName) ||
      item.tlsServerName ||
      (c.localPort ? target : item.server.hostname.replace(/^\[|\]$/g, ''))
    if (
      !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(jump) ||
      !host(target) ||
      !host(tlsServerName) ||
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      item.server.protocol !== 'https:'
    ) {
      item.blocked =
        'Invalid SSH mapping. Use a local SSH alias, a destination host and a valid port with HTTPS.'
      continue
    }
    item.forward = { jump, host: target, port, tlsServerName }
    c.connection = 'ssh'
    delete c.localPort
  }
}

async function readConfig(file: string) {
  const raw = await readFile(file, 'utf8')
  const doc = parseDocument(raw, { logLevel: 'silent', uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length) return
  const config = object(doc.toJS({ maxAliasCount: 32 }))
  if (config.kind && config.kind !== 'Config') return
  return {
    targets: index(config.clusters, 'cluster'),
    users: index(config.users, 'user'),
    contexts: index(config.contexts, 'context'),
    digest: hash(raw),
  }
}

// Only the native file picker can initiate a review. Never expose helper arguments or
// environment values to the picker. Discovery checks the digest again after the user responds.
export async function helperReviews(selected: string[], approved: ReadonlyMap<string, string>) {
  const reviews: { file: string; digest: string; commands: string[] }[] = []
  const configured = new Set(paths(process.env.KUBEDECK_TRUSTED_CONFIGS))
  for (const file of await configFiles(selected, true)) {
    if (configured.has(file)) continue
    try {
      const parsed = await readConfig(file)
      if (!parsed || approved.get(file) === parsed.digest) continue
      const commands = new Set<string>()
      for (const ctx of parsed.contexts.values()) {
        const target = parsed.targets.get(text(ctx.cluster))
        if (!target || (target['insecure-skip-tls-verify'] ?? false) !== false) continue
        const user = parsed.users.get(text(ctx.user))
        if (!user) continue
        if (user.exec) commands.add(text(object(user.exec).command))
        if (user['auth-provider']) {
          const provider = object(user['auth-provider'])
          commands.add(text(object(provider.config)['cmd-path']) || text(provider.name))
        }
      }
      // Reject invisible control characters that could obscure a helper's identity in the picker.
      if (
        !commands.size ||
        [file, ...commands].some((v) => !v.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))
      )
        continue
      reviews.push({ file, digest: parsed.digest, commands: [...commands] })
    } catch {
      // Unreadable files and ambiguous references cannot receive an approval.
    }
  }
  return reviews
}

export async function discover(
  extraPaths: string[] = [],
  options: {
    explicitOnly?: boolean
    signal?: AbortSignal
    approvedHelpers?: ReadonlyMap<string, string>
  } = {},
): Promise<Cluster[]> {
  localAliases.clear()
  const found = new Map<string, Entry>()
  for (const file of await configFiles(extraPaths, !!options.explicitOnly)) {
    try {
      const parsed = await readConfig(file)
      if (!parsed) continue
      const { targets, users, contexts, digest } = parsed
      const approval = options.explicitOnly ? options.approvedHelpers?.get(file) : undefined
      for (const [context, ctx] of contexts) {
        const target = targets.get(text(ctx.cluster))
        if (!target) continue
        try {
          const item = descriptor(
            file,
            digest,
            context,
            ctx,
            target,
            users.get(text(ctx.user)) || {},
            approval,
          )
          if (item) {
            if (contexts.size > 1) item.cluster.multiContext = true
            found.set(item.cluster.id, item)
          }
        } catch {
          /* Ignore malformed endpoints independently. */
        }
      }
    } catch {
      /* Unrelated or malformed files must never leak content through parser errors. */
    }
  }
  await configureRoutes(found)
  options.signal?.throwIfAborted()
  for (const [id, running] of tunnels) {
    const item = found.get(id)
    if (!item || routeKey(item) !== running.key) stop(id)
  }
  localAliases.clear()
  entries = found
  explicitCatalog = !!options.explicitOnly
  return [...found.values()].map((item) => ({ ...item.cluster }))
}

// Retain exact path identity for explicit imports, even if many files are named config.
export function fromLocalPaths(id: string, files: Set<string>, directories: Set<string>) {
  const entry = entries.get(id)
  return !!entry && (files.has(entry.file) || directories.has(dirname(entry.file)))
}
function selected(id: string) {
  const item = entries.get(id)
  if (!item) throw new Error('Unknown cluster. Refresh the cluster list.')
  if (item.blocked) throw new Error(item.blocked)
  try {
    if (statSync(item.file).size > maxBytes || hash(readFileSync(item.file, 'utf8')) !== item.digest)
      throw new Error()
  } catch {
    throw new Error(contextChanged)
  }
  return item
}

export function clearLocalAlias(id: string): void {
  localAliases.delete(id)
}

// The caller supplies only peers whose direct probes succeeded. Never inherit
// a different context's credentials, CA, proxy settings or another alias.
export function tryLocalAlias(id: string, healthyIds: string[]): string | undefined {
  clearLocalAlias(id)
  let source: Entry
  try {
    source = selected(id)
  } catch {
    return
  }
  if (!source.aliasIdentity || source.forward) return
  for (const peerId of healthyIds) {
    const candidate = entries.get(peerId)
    if (
      !candidate ||
      id === peerId ||
      localAliases.has(peerId) ||
      candidate.forward ||
      candidate.aliasIdentity !== source.aliasIdentity ||
      candidate.cluster.connection !== 'loopback' ||
      !candidate.cluster.localPort ||
      candidate.server.origin === source.server.origin
    )
      continue
    try {
      selected(peerId)
    } catch {
      continue
    }
    localAliases.set(id, peerId)
    return peerId
  }
}

function aliasPeer(id: string) {
  const peerId = localAliases.get(id)
  if (!peerId) return
  // Re-read the peer's fingerprint just before every use, like the original.
  if (localAliases.has(peerId)) throw new Error(contextChanged)
  return selected(peerId)
}

export function kubectlArgs(id: string): string[] {
  const item = selected(id)
  const args = ['--kubeconfig', item.file, '--context', item.cluster.context]
  const peer = aliasPeer(id)
  if (peer) {
    args.push('--server', peer.server.origin)
    if (!item.tlsServerName && peer.tlsServerName) args.push('--tls-server-name', peer.tlsServerName)
  } else if (item.forward) {
    const running = tunnels.get(id)
    if (!running?.ready || running.key !== routeKey(item))
      throw new Error('SSH tunnel has not connected yet.')
    args.push(
      '--server',
      'https://127.0.0.1:' + running.port + item.server.pathname,
      '--tls-server-name',
      item.forward.tlsServerName,
    )
  }
  return args
}

function listening(hostname: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: hostname.replace(/^\[|\]$/g, ''), port })
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(600, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', () => reject(new Error('No loopback port available for SSH.')))
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() =>
        address && typeof address !== 'string'
          ? resolve(address.port)
          : reject(new Error('SSH port allocation failed.')),
      )
    })
  })
}

function stop(id: string) {
  const running = tunnels.get(id)
  tunnels.delete(id)
  if (running && running.child.exitCode === null) running.child.kill('SIGTERM')
}

async function start(id: string, item: Entry) {
  const route = item.forward
  if (!route) {
    const port = item.cluster.localPort
    if (port && !(await listening(item.server.hostname, port)))
      throw new Error(
        'No local tunnel is listening on port ' +
          port +
          '. Start it or set KUBEDECK_TUNNELS for automatic SSH.',
      )
    return
  }
  const existing = tunnels.get(id)
  if (existing?.ready && existing.key === routeKey(item) && (await listening('127.0.0.1', existing.port)))
    return
  stop(id)
  const port = await freePort()
  if (entries.get(id)?.forward && routeKey(selected(id)) === routeKey(item) && pending.has(id)) {
    const target = isIP(route.host) === 6 ? '[' + route.host + ']' : route.host
    const child = spawn(
      'ssh',
      [
        '-N',
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'UpdateHostKeys=no',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'PermitLocalCommand=no',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPath=none',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=2',
        '-L',
        '127.0.0.1:' + port + ':' + target + ':' + route.port,
        '--',
        route.jump,
      ],
      { shell: false, stdio: 'ignore', windowsHide: true },
    )
    const running: Running = { child, port, key: routeKey(item), ready: false }
    tunnels.set(id, running)
    const exited = () => {
      if (tunnels.get(id) === running) tunnels.delete(id)
    }
    child.once('exit', exited)
    child.once('error', exited)
    const timeout = Date.now() + 12_000
    while (Date.now() < timeout && tunnels.get(id) === running) {
      await delay(100)
      if ((await listening('127.0.0.1', port)) && tunnels.get(id) === running) {
        running.ready = true
        return
      }
    }
    if (tunnels.get(id) === running) stop(id)
    throw new Error(
      'SSH could not open the tunnel. Check the SSH alias, trusted host key and local credentials.',
    )
  }
  throw new Error(contextChanged)
}

export async function prepare(id: string): Promise<void> {
  const item = selected(id)
  const peer = aliasPeer(id)
  if (peer) return start(id, peer)
  const active = pending.get(id)
  if (active) return active
  const task = start(id, item)
  pending.set(id, task)
  try {
    await task
  } finally {
    if (pending.get(id) === task) pending.delete(id)
  }
}

export function cleanup() {
  // A temporary editor catalog belongs only to its tab. Standalone cleanup just stops routes.
  if (explicitCatalog) entries.clear()
  localAliases.clear()
  pending.clear()
  for (const id of tunnels.keys()) stop(id)
}
