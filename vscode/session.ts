import { accessSync, constants } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import {
  cleanup,
  clearLocalAlias,
  discover,
  helperReviews,
  tryLocalAlias,
  type Cluster,
} from '../server/connections'
import { command } from '../server/console'
import { kube, stopForwards } from '../server/kube'

type Status = {
  status: 'connecting' | 'connected' | 'failed'
  version?: string
  error?: string
  via?: string
  checked?: number
}
type Params = Record<string, unknown>
type Services = {
  trusted: () => boolean
  changed: () => void
  openSsh: (alias: string) => Promise<void>
  pick: () => Promise<string[] | undefined>
  reviewHelpers?: (files: { file: string; commands: string[] }[]) => Promise<string[]>
  confirm: (kind: 'replace' | 'discard') => Promise<boolean>
  save: (name: string, text: string) => Promise<boolean>
}

export function safeMessage(error: unknown) {
  return (error instanceof Error ? error.message : 'Request failed.')
    .replace(/https?:\/\/[^\s]+/gi, '[endpoint]')
    .replaceAll(homedir(), '~')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [hidden]')
    .slice(0, 950)
}

function hasKubectl() {
  return (process.env.PATH || '').split(delimiter).some((dir) => {
    if (!isAbsolute(dir)) return false
    try {
      accessSync(join(dir, process.platform === 'win32' ? 'kubectl.exe' : 'kubectl'), constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

function decode(body: unknown): { id: string; action: string; params: Params } {
  if (typeof body !== 'string' || body.length > 18 * 1024 * 1024) throw Error('Invalid request size.')
  let req
  try {
    req = JSON.parse(body)
  } catch {
    throw Error('Invalid request.')
  }
  if (
    typeof req?.id !== 'string' ||
    typeof req.action !== 'string' ||
    !req.params ||
    typeof req.params !== 'object' ||
    Array.isArray(req.params)
  )
    throw Error('Invalid request.')
  if (req.action !== 'saveFile' && Buffer.byteLength(body) > 1024 * 1024) throw Error('Request is too large.')
  return req
}

// The extension host owns the file list and access level. Neither can be supplied by a webview message.
export class EditorSession {
  readonly abort = new AbortController()
  private files = new Set<string>()
  private approvedHelpers = new Map<string, string>()
  private inventory: Cluster[] = []
  private states = new Map<string, Status>()
  private jobs = new Map<string, Promise<Status>>()
  private scanning = false
  private probing = false
  private writable = false
  constructor(private readonly services: Services) {}
  get clusters() {
    return this.inventory
  }
  get writes() {
    return this.writable && this.services.trusted() && !this.abort.signal.aborted
  }
  get closed() {
    return this.abort.signal.aborted
  }
  private live() {
    this.abort.signal.throwIfAborted()
    if (!this.services.trusted())
      throw Error('Restricted Mode allows the offline sample only. Live access requires a trusted workspace.')
  }
  setWrites(enabled: boolean) {
    this.live()
    if (enabled && (!this.inventory.length || this.scanning))
      throw Error('Add a trusted local kubeconfig first.')
    this.writable = enabled
    this.services.changed()
  }
  private catalog() {
    const live = this.services.trusted()
    return {
      clusters: live ? this.inventory : [],
      states: live ? Object.fromEntries(this.states) : {},
      allowWrites: this.writes,
      scope: live ? 'Kubernetes' : 'Restricted Mode',
      probing: this.probing,
      kubectlAvailable: !live || !this.inventory.length || hasKubectl(),
    }
  }
  private async scan(pick: boolean) {
    if (this.scanning || this.probing || this.jobs.size)
      throw Error('Wait for the current connection check to finish.')
    this.scanning = true
    try {
      const selected = pick ? await this.services.pick() : []
      this.live()
      if (!selected || (pick && !selected.length)) return null
      const paths = new Set(this.files)
      const picked = new Set<string>()
      for (const file of selected) {
        if (!isAbsolute(file) || !(await stat(file).catch(() => null))?.isFile())
          throw Error('Select a local kubeconfig file.')
        const path = await realpath(file)
        paths.add(path)
        picked.add(path)
      }
      const approvedHelpers = new Map(this.approvedHelpers)
      if (picked.size && this.services.reviewHelpers) {
        const reviews = await helperReviews([...picked], approvedHelpers)
        this.live()
        if (reviews.length) {
          const allowed = new Set(
            await this.services.reviewHelpers(reviews.map(({ file, commands }) => ({ file, commands }))),
          )
          this.live()
          for (const { file, digest } of reviews) {
            if (allowed.has(file)) approvedHelpers.set(file, digest)
            else approvedHelpers.delete(file)
          }
        }
      }
      const old = new Set(this.inventory.map((c) => c.id))
      this.live()
      const items = paths.size
        ? await discover([...paths], { explicitOnly: true, signal: this.abort.signal, approvedHelpers })
        : []
      this.live()
      this.writable = false
      this.inventory = items
      this.files = paths
      this.approvedHelpers = approvedHelpers
      this.states.clear()
      this.services.changed()
      return { ...this.catalog(), added: items.filter((c) => !old.has(c.id)).length }
    } finally {
      this.scanning = false
    }
  }
  private async run(id: string, action: string, params: Params, writes: boolean) {
    this.live()
    if (this.scanning) throw Error('Wait for the context list to refresh.')
    if (!this.inventory.some((c) => c.id === id)) throw Error('Select an available context first.')
    return kube(id, action, params, writes, this.services.openSsh, this.abort.signal)
  }
  private async connect(id: string, via?: string): Promise<Status> {
    const { version } = await this.run(id, 'connect', {}, false)
    return { status: 'connected', version, ...(via && { via }), checked: Date.now() }
  }
  private async retryVerified(id: string): Promise<Status | undefined> {
    this.live()
    const healthy = [...this.states]
      .filter(([, state]) => state.status === 'connected' && !state.via)
      .map(([key]) => key)
    const via = tryLocalAlias(id, healthy)
    if (!via) return
    try {
      return await this.connect(id, via)
    } catch {
      if (!this.closed) clearLocalAlias(id)
    }
  }
  private probe(id: string, retryOnly = false): Promise<Status> {
    const job = this.jobs.get(id)
    if (job) return job
    const previous = this.states.get(id)
    this.states.set(id, { status: 'connecting' })
    const check = async (): Promise<Status> => {
      if (retryOnly && previous?.status === 'failed') return (await this.retryVerified(id)) ?? previous
      try {
        return await this.connect(id, previous?.via)
      } catch (err) {
        if (!this.closed) {
          clearLocalAlias(id)
          if (!this.probing) {
            const verified = await this.retryVerified(id)
            if (verified) return verified
          }
        }
        return { status: 'failed', error: safeMessage(err), checked: Date.now() }
      }
    }
    const pending = check()
      .then((state) => {
        if (!this.closed) this.states.set(id, state)
        return state
      })
      .finally(() => this.jobs.delete(id))
    this.jobs.set(id, pending)
    return pending
  }
  private probeAll() {
    if (this.probing) return
    const queue = this.inventory.slice()
    this.probing = true
    void Promise.all(
      Array.from({ length: 4 }, async () => {
        while (!this.closed && this.services.trusted() && queue.length) await this.probe(queue.shift()!.id)
      }),
    )
      .then(async () => {
        // Wait for every direct probe before resolving a failed peer. Selection order must not matter.
        for (const { id } of this.inventory) {
          if (this.closed || !this.services.trusted()) return
          if (this.states.get(id)?.status === 'failed') await this.probe(id, true)
        }
      })
      .finally(() => {
        this.probing = false
      })
  }
  async request(body: unknown): Promise<unknown> {
    this.abort.signal.throwIfAborted()
    const { id, action, params } = decode(body)
    if (action === 'catalog') return this.catalog()
    if (action === 'confirm') {
      if (params.kind !== 'discard' && params.kind !== 'replace') throw Error('Invalid confirmation.')
      return this.services.confirm(params.kind)
    }
    if (action === 'saveFile') {
      const { name, text } = params
      if (
        typeof name !== 'string' ||
        !/^[-a-zA-Z0-9_. ]{1,215}\.(?:csv|ya?ml|json|log|txt)$/i.test(name) ||
        name.startsWith('.') ||
        typeof text !== 'string' ||
        Buffer.byteLength(text) > 16 * 1024 * 1024
      )
        throw Error('Invalid export name or size.')
      return this.services.save(name, text)
    }
    this.live()
    if (action === 'pickConfigs') return this.scan(true)
    if (action === 'rescan') return this.scan(false)
    if (action === 'connectAll') {
      if (this.scanning) throw Error('Wait for the context list to refresh.')
      this.probeAll()
      return this.catalog()
    }
    if (!this.inventory.some((c) => c.id === id)) throw Error('Select an available context first.')
    if (action === 'connect') return this.probe(id)
    if (action === 'console') {
      if (
        typeof params.input !== 'string' ||
        (params.namespace !== undefined && typeof params.namespace !== 'string')
      )
        throw Error('Invalid command.')
      const op = command(params.input, params.namespace || '')
      return this.run(id, op.action, op.params, false)
    }
    return this.run(id, action, params, this.writes)
  }
  dispose() {
    if (this.closed) return
    this.abort.abort()
    this.writable = false
    stopForwards()
    cleanup()
    this.files.clear()
    this.approvedHelpers.clear()
    this.inventory = []
    this.states.clear()
  }
}
