import { createServer, type ServerResponse, type IncomingMessage } from 'node:http'
import { readFile, stat, realpath } from 'node:fs/promises'
import { accessSync, constants } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { resolve, extname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import {
  discover,
  cleanup,
  fromLocalPaths,
  tryLocalAlias,
  clearLocalAlias,
  type Cluster,
} from './connections'
import { kube, stopForwards } from './kube'
import { command } from './console'

const args = process.argv.slice(2)
const opt = (flag: string) => {
  const i = args.indexOf(flag)
  return i < 0 ? '' : args[i + 1] || ''
}
const host = '127.0.0.1',
  port = Number(opt('--port') || process.env.KUBEDECK_PORT || 47831)
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw Error('Choose a port between 1024 and 65535.')
const origin = 'http://' + host + ':' + port
const write = args.includes('--write')
const desktopKubectl = args.includes('--desktop')
  ? (process.env.PATH || '').split(':').some((folder) => {
      if (!isAbsolute(folder)) return false
      try {
        accessSync(resolve(folder, 'kubectl'), constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  : undefined
const web = resolve('dist/web'),
  token = randomBytes(32).toString('hex')
const paths = args.flatMap((v, i) => (v === '--config' && args[i + 1] ? [args[i + 1]] : []))
const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}
let clusters: Cluster[] = []
let bootError = ''
const states = new Map<
  string,
  { status: string; error?: string; version?: string; via?: string; checked?: number }
>()
const active = new Map<string, Promise<any>>()
const matches = (c: Cluster, q: string) => [c.id, c.source, c.name, c.context].includes(q)
const describeError = (e: unknown) => {
  const message = (e instanceof Error ? e.message : 'Request failed')
    .replace(/https?:\/\/[^\s]+/gi, '[endpoint]')
    .replace(/ocid1\.[\w.-]+/gi, '[identifier]')
    .replaceAll(homedir(), '~')
    .slice(0, 950)
  if (/certificate signed by unknown|tls: failed to verify/i.test(message))
    return 'The certificate does not match this context. Check the endpoint, certificate authority and tunnel destination.'
  if (/connection .*refused/i.test(message))
    return 'Endpoint refused the connection. Check that the API endpoint is active and the correct tunnel or network route is available.'
  if (
    /getting credentials|expired|failed with exit code|authenticat.*failed|security.token|unauthorized/i.test(
      message,
    )
  )
    return 'Local authentication failed. Renew your CLI session for this context, then retry.'
  return message
}
async function scan() {
  if (args.includes('--desktop') && args.includes('--demo')) return
  try {
    const all = await discover(paths)
    const files = new Set<string>(),
      directories = new Set<string>()
    for (const p of paths) {
      const absolute = await realpath(p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : resolve(p)).catch(
        () => null,
      )
      if (!absolute) continue
      if ((await stat(absolute).catch(() => null))?.isDirectory()) directories.add(absolute)
      else files.add(absolute)
    }
    clusters = all.filter(
      (c) =>
        args.includes('--all-contexts') ||
        fromLocalPaths(c.id, files, directories) ||
        /(^|[. _-])(bio|biometrics?|abis)([. _-]|$)/i.test(c.source + ' ' + c.context + ' ' + c.namespace),
    )
    states.clear()
    bootError = ''
  } catch (e) {
    bootError = describeError(e)
  }
}
const data = () => ({
  clusters,
  scope: args.includes('--all-contexts') ? 'All contexts' : 'Biometrics',
  states: Object.fromEntries(states),
  allowWrites: write,
  kubectlAvailable: desktopKubectl,
  error: bootError,
  initial: args.includes('--demo')
    ? 'demo'
    : opt('--context')
      ? clusters.find((c) => matches(c, opt('--context')))?.id
      : '',
  all: args.includes('--all'),
})
async function retryLocal(id: string) {
  const healthy = [...states].filter(([, s]) => s.status === 'connected' && !s.via).map(([key]) => key)
  const via = tryLocalAlias(id, healthy)
  if (!via) return
  try {
    const { version } = await kube(id, 'connect', {}, false)
    const result = { version, status: 'connected', via, checked: Date.now() }
    states.set(id, result)
    return result
  } catch {
    clearLocalAlias(id)
  }
}
async function probe(id: string) {
  if (active.has(id)) return active.get(id)
  const job = (async () => {
    const previous = states.get(id)
    states.set(id, { status: 'connecting' })
    try {
      const { version } = await kube(id, 'connect', {}, false)
      const r = { version, status: 'connected', via: previous?.via, checked: Date.now() }
      states.set(id, r)
      return r
    } catch (e) {
      const r = { error: describeError(e), status: 'failed', checked: Date.now() }
      states.set(id, r)
      return !probing ? ((await retryLocal(id)) ?? r) : r
    } finally {
      active.delete(id)
    }
  })()
  active.set(id, job)
  return job
}
let probing = false
function probeAll() {
  if (probing) return
  probing = true
  const q = [...clusters]
  void Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let c = q.shift(); c; c = q.shift()) await probe(c.id)
    }),
  )
    .then(async () => {
      for (const c of clusters) if (states.get(c.id)?.status === 'failed') await retryLocal(c.id)
    })
    .finally(() => (probing = false))
}
function json(res: ServerResponse, code: number, payload: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error('Request is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Error('Invalid request.')
  }
}
async function rpc(req: IncomingMessage, res: ServerResponse) {
  if (
    req.method !== 'POST' ||
    req.headers.origin !== origin ||
    req.headers['x-kubedeck'] !== token ||
    !req.headers['content-type']?.startsWith('application/json')
  )
    return json(res, 403, { error: 'Reload KubeDeck to reconnect to your local session.' })
  const { id, action, params = {} } = await body(req)
  if (typeof action !== 'string' || !params || typeof params !== 'object' || Array.isArray(params))
    throw Error('Invalid action.')
  if (action === 'catalog') return json(res, 200, { ...data(), probing })
  if (action === 'rescan') {
    if (probing) throw Error('Wait for the current connection checks to finish.')
    await scan()
    if (!args.includes('--no-probe') && !args.includes('--all-contexts') && !args.includes('--demo'))
      probeAll()
    return json(res, 200, { ...data(), probing })
  }
  if (action === 'addPath') {
    if (probing) throw Error('Wait for the current connection checks to finish.')
    const p = typeof params.path === 'string' ? params.path.trim() : ''
    if (!p || p.length > 2048 || /\0|[\r\n]/.test(p) || (!isAbsolute(p) && !p.startsWith('~/')))
      throw Error('Enter the absolute path to a trusted local file or directory.')
    const file = p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : p
    const s = await stat(file).catch(() => undefined)
    if (!s || (!s.isFile() && !s.isDirectory())) throw Error('File or directory unavailable on this machine.')
    const before = new Map(clusters.map((c) => [c.id, c]))
    const prior = new Map(states)
    if (!paths.includes(file)) paths.push(file)
    await scan()
    if (bootError) throw Error(bootError)
    for (const c of clusters) {
      const s = prior.get(c.id)
      if (s && !s.via) states.set(c.id, s)
    }
    return json(res, 200, { ...data(), added: clusters.filter((c) => !before.has(c.id)).length })
  }
  if (action === 'connectAll') {
    probeAll()
    return json(res, 200, { ...data(), probing })
  }
  if (!clusters.some((c) => c.id === id)) throw Error('Select an available cluster first.')
  if (action === 'connect') return json(res, 200, await probe(id))
  if (action === 'console') {
    const op = command(params.input, params.namespace || '')
    return json(res, 200, await kube(id, op.action, op.params, false))
  }
  return json(res, 200, await kube(id, action, params, write))
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
  )
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (
    req.headers.host !== host + ':' + port ||
    (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
  )
    return json(res, 403, { error: 'Local requests only.' })
  try {
    const url = new URL(req.url || '/', origin)
    if (url.pathname === '/api') return await rpc(req, res)
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' })
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (!/^\/(index\.html|logo\.svg|assets\/[a-zA-Z0-9_.-]+)$/.test(path) || !types[extname(path)])
      return json(res, 404, { error: 'Not found.' })
    const file = await readFile(web + path).catch(() => null)
    if (!file) return json(res, 404, { error: 'File unavailable. Run npm run build.' })
    const html = path === '/index.html'
    res.writeHead(200, {
      'Content-Type': types[extname(path)],
      'Cache-Control': html ? 'no-store' : 'public,max-age=31536000,immutable',
    })
    res.end(html ? file.toString().replace('__LOCAL_SESSION__', token) : file)
  } catch (e) {
    json(res, 400, { error: describeError(e) })
  }
})
async function start() {
  await scan()
  if (bootError) console.error(bootError)
  if (args[0] === 'list') {
    console.table(
      clusters.map(({ id, provider, context, source, connection }) => ({
        id,
        provider,
        context,
        source,
        connection,
      })),
    )
    return
  }
  if (opt('--context') && clusters.filter((c) => matches(c, opt('--context'))).length !== 1)
    throw Error('Select a unique context ID from kubedeck list.')
  server.on('error', (e: any) => {
    console.error(
      e.code === 'EADDRINUSE' ? 'Port in use. Try --port ' + (port + 1) : 'Could not start local server.',
    )
    process.exitCode = 1
  })
  server.listen(port, host, () => {
    if (args.includes('--desktop')) {
      // The parent owns the write end of this pipe, including when the window crashes.
      process.stdin.once('end', stop)
      process.stdin.resume()
    }
    console.log(
      'KubeDeck  ·  ' +
        origin +
        '  ·  ' +
        clusters.length +
        ' contexts  ·  ' +
        (write ? 'writes enabled' : 'read-only'),
    )
    if (
      !args.includes('--demo') &&
      !args.includes('--no-probe') &&
      !opt('--context') &&
      (!args.includes('--all-contexts') || args.includes('--all'))
    )
      probeAll()
    else if (opt('--context')) void probe(data().initial!)
    if (!args.includes('--no-open')) {
      const launcher =
        process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open'
      const child = spawn(launcher, [origin], { stdio: 'ignore', detached: true })
      child.on('error', () => console.log('Open ' + origin))
      child.unref()
    }
  })
}
let stopping = false
function stop() {
  if (stopping) return
  stopping = true
  if (args.includes('--desktop')) process.stdin.pause()
  stopForwards()
  cleanup()
  server.close()
  server.closeAllConnections()
  const fallback = setTimeout(() => process.exit(0), 300)
  if (!args.includes('--desktop')) fallback.unref()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
process.on('exit', () => {
  cleanup()
  stopForwards()
})
start().catch((e) => {
  console.error(describeError(e))
  process.exitCode = 1
})
