import { editorRequest, inEditor } from './editor'
import type { Cluster } from '../server/connections'
export type { Cluster }
export type Status = {
  status: 'connected' | 'connecting' | 'failed'
  version?: string
  via?: string
  error?: string
  checked?: number
}
export type Catalog = {
  clusters: Cluster[]
  states: Record<string, Status>
  allowWrites: boolean
  kubectlAvailable?: boolean
  initial?: string
  all?: boolean
  error?: string
  probing?: boolean
  scope?: string
}
export const demo: Cluster = {
  id: 'demo',
  name: inEditor ? 'sample-cluster' : 'bio-phx-beta',
  context: inEditor ? 'sample-cluster' : 'bio-phx-beta',
  provider: inEditor ? 'Kubernetes' : 'OKE',
  source: 'Built-in sample',
  environment: 'beta',
  region: inEditor ? 'local' : 'us-phoenix-1',
  connection: 'direct',
  namespace: 'default',
  auth: 'Offline',
}
const session = document.querySelector('meta[name=local-session]')?.getAttribute('content') || ''
const inflight = new Map<string, Promise<any>>()
// Keep only short-lived, already-redacted list snapshots in this browser tab.
// Mutation, explicit refresh and context changes invalidate the entire generation.
const recent = new Map<string, { time: number; data: any }>()
let generation = 0
export function resetSnapshots() {
  generation++
  recent.clear()
  inflight.clear()
}
export function searchSnapshot(id: string, namespace: string, query: string) {
  if (query.trim().length < 2) return []
  const terms = query.toLowerCase().trim().split(/\s+/)
  const found = new Map<string, { resource: string; name: string; ns: string }>()
  for (const [key, entry] of recent) {
    if (Date.now() - entry.time > 60000) continue
    const [cluster, action, resource] = JSON.parse(key)
    if (id !== cluster || action !== 'list' || !entry.data?.items) continue
    for (const row of entry.data.items) {
      const name = row.metadata?.name,
        ns = row.metadata?.namespace || ''
      if (!name || (namespace && ns && ns !== namespace)) continue
      const k = [resource, ns, name].join('/')
      if (terms.every((q) => k.toLowerCase().includes(q))) found.set(k, { resource, ns, name })
      if (found.size >= 8) return [...found.values()]
    }
  }
  return [...found.values()]
}
export function call(id: string, action: string, params: Record<string, any> = {}): Promise<any> {
  if (id === 'demo') return import('./sample').then((d) => d.sample(action, params))
  if (
    ![
      'list',
      'metrics',
      'catalog',
      'connect',
      'get',
      'resources',
      'logs',
      'nodeLogs',
      'nodeAccess',
      'describe',
      'permissions',
      'canI',
      'rolloutHistory',
      'helm',
      'helmHistory',
      'helmCharts',
      'helmValues',
      'console',
      'forwards',
      'dryRun',
    ].includes(action)
  )
    resetSnapshots()
  const epoch = generation
  const key = JSON.stringify([id, action, params.resource || '', params.namespace || '', params.limit || 500])
  const cacheable =
    (action === 'metrics' ||
      (action === 'list' &&
        [
          'pods',
          'nodes',
          'deployments',
          'services',
          'namespaces',
          'events',
          'replicasets',
          'statefulsets',
          'daemonsets',
        ].includes(params.resource))) &&
    !params.continue &&
    !params.selector &&
    !params.fieldSelector
  const snapshot = cacheable ? recent.get(key) : undefined
  if (snapshot && Date.now() - snapshot.time < 7000) return Promise.resolve(snapshot.data)
  const body = JSON.stringify({ id, action, params })
  const share = ['catalog', 'connect', 'list', 'get', 'resources', 'metrics', 'forwards'].includes(action)
  if (share && inflight.has(body)) return inflight.get(body)!
  const transport = inEditor
    ? editorRequest(body)
    : fetch('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-KubeDeck': session },
        body,
        signal: AbortSignal.timeout(155000),
      }).then(async (r) => {
        const d = await r.json()
        if (!r.ok) throw Error(d.error || 'The local service is unavailable.')
        return d
      })
  const result = transport
    .then((d) => {
      if (cacheable && epoch === generation) {
        recent.delete(key)
        if (recent.size >= 12) recent.delete(recent.keys().next().value!)
        recent.set(key, { time: Date.now(), data: d })
      }
      return d
    })
    .catch((e) => {
      if (e instanceof TypeError)
        throw Error('Local server unavailable. Start KubeDeck and reload this page.')
      throw e
    })
  if (share) {
    inflight.set(body, result)
    const done = () => {
      if (inflight.get(body) === result) inflight.delete(body)
    }
    result.then(done, done)
  }
  return result
}
export const getName = (c: Cluster) =>
  c.id === 'demo'
    ? inEditor
      ? 'Kubernetes sandbox'
      : 'Biometrics sandbox'
    : c.source === 'config' || c.multiContext
      ? c.context
      : c.source
export const displayRegion = (r: string) =>
  inEditor
    ? r || 'Local'
    : {
        'us-phoenix-1': 'Phoenix',
        'us-ashburn-1': 'Ashburn',
        'ap-mumbai-1': 'Mumbai',
        'eu-frankfurt-1': 'Frankfurt',
      }[r] ||
      r ||
      'Local'
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const stored = <T>(key: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem('kd.' + key) ?? 'null') ?? d
  } catch {
    return d
  }
}
export const save = (key: string, v: unknown) => {
  try {
    localStorage.setItem('kd.' + key, JSON.stringify(v))
  } catch {}
}
export const ago = (v: string) => {
  const n = Math.max(0, Math.floor((Date.now() - Date.parse(v)) / 1000))
  return !Number.isFinite(n)
    ? '—'
    : n < 60
      ? n + 's'
      : n < 3600
        ? Math.floor(n / 60) + 'm'
        : n < 86400
          ? Math.floor(n / 3600) + 'h'
          : Math.floor(n / 86400) + 'd'
}
