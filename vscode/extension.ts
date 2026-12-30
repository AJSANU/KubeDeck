import * as vscode from 'vscode'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { EditorSession, safeMessage } from './session'

const { window, workspace, commands, Uri } = vscode
const routes = [
  ['overview', 'Overview', 'dashboard'],
  ['pods', 'Pods', 'package'],
  ['deployments', 'Deployments', 'layers'],
  ['nodes', 'Nodes', 'server'],
  ['events', 'Events', 'pulse'],
  ['logs', 'Logs', 'output'],
  ['signals', 'Health signals', 'heart'],
  ['topology', 'Topology', 'type-hierarchy'],
  ['capacity', 'GPU planner', 'circuit-board'],
  ['helm', 'Helm', 'archive'],
  ['forwards', 'Port forwards', 'ports'],
]

function webviewHtml(webview: vscode.Webview, root: vscode.Uri) {
  const nonce = randomBytes(18).toString('hex')
  const src = webview.cspSource
  const policy = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "connect-src 'none'",
    'img-src ' + src + ' data:',
    'font-src ' + src,
    'style-src ' + src + " 'unsafe-inline'",
    "script-src 'nonce-" + nonce + "' " + src,
  ].join('; ')
  return readFileSync(join(root.fsPath, 'index.html'), 'utf8')
    .replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace(/<meta name="local-session"[^>]*>/, '')
    .replace(
      /(src|href)="\.\/(logo\.svg|assets\/[\w.-]+)"/g,
      (_, attr, asset) => attr + '="' + webview.asWebviewUri(Uri.joinPath(root, asset)).toString() + '"',
    )
    .replace('<script ', '<script nonce="' + nonce + '" ')
}
function waitForSignal() {
  let resolve!: (value: boolean) => void
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  const timer = setTimeout(() => resolve(false), 20000)
  return {
    promise,
    finish: (value: boolean) => {
      clearTimeout(timer)
      resolve(value)
    },
  }
}

class Dashboard {
  readonly panel: vscode.WebviewPanel
  readonly session: EditorSession
  private ready = waitForSignal()
  private sample?: ReturnType<typeof waitForSignal>
  active = ''
  constructor(
    context: vscode.ExtensionContext,
    private changed: () => void,
    closed: () => void,
  ) {
    const root = Uri.joinPath(context.extensionUri, 'web')
    this.panel = window.createWebviewPanel('kubedeck.dashboard', 'KubeDeck', vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      retainContextWhenHidden: true,
      localResourceRoots: [root],
      enableFindWidget: true,
    })
    this.panel.iconPath = Uri.joinPath(context.extensionUri, 'icon.png')
    this.session = new EditorSession({
      trusted: () => workspace.isTrusted,
      changed,
      pick: async () => {
        const files = await window.showOpenDialog({
          title: 'Choose trusted local kubeconfigs. Credential helpers can run on connection.',
          openLabel: 'Add to KubeDeck',
          defaultUri: Uri.file(join(homedir(), '.kube')),
          canSelectMany: true,
          canSelectFiles: true,
          canSelectFolders: false,
        })
        if (files?.some((f) => f.scheme !== 'file')) throw Error('Select files on this computer.')
        return files?.map((f) => f.fsPath)
      },
      reviewHelpers: async (files) => {
        if (!workspace.isTrusted || this.session.closed) return []
        // File paths and executable names are local to this native prompt. No arguments,
        // credentials or approval decisions are sent through the webview.
        const display = (value: string) => value.replaceAll('$(', '\\$(')
        const choices = files.map(({ file, commands }) => ({
          label: display(basename(file)),
          description: display(file),
          detail: 'Runs locally with your permissions — ' + commands.map(display).join(' · '),
          file,
          picked: false,
        }))
        const selected = await window.showQuickPick(choices, {
          title: 'Allow credential helpers for this KubeDeck tab?',
          placeHolder: 'Select only files you have reviewed. Esc keeps helpers blocked.',
          canPickMany: true,
          matchOnDescription: true,
          matchOnDetail: true,
          ignoreFocusOut: true,
        })
        return selected?.map(({ file }) => file) ?? []
      },
      save: async (name, text) => {
        const dest = await window.showSaveDialog({
          title: 'Save KubeDeck export locally',
          defaultUri: Uri.file(join(homedir(), name)),
          saveLabel: 'Save export',
        })
        if (!dest || this.session.closed) return false
        if (dest.scheme !== 'file') throw Error('Choose a local file.')
        await workspace.fs.writeFile(dest, Buffer.from(text, 'utf8'))
        return true
      },
      confirm: async (kind) => {
        const replace = kind === 'replace'
        const button = replace ? 'Replace' : 'Discard'
        return (
          button ===
          (await window.showWarningMessage(
            replace ? 'Replace your edited manifest with the example?' : 'Discard your YAML changes?',
            { modal: true },
            button,
          ))
        )
      },
      openSsh: async (alias) => {
        if (!this.session.writes) throw Error('This session is read-only.')
        window.createTerminal({ name: 'KubeDeck SSH', shellPath: 'ssh', shellArgs: ['--', alias] }).show()
      },
    })
    const listener = this.panel.webview.onDidReceiveMessage((m) => void this.receive(m))
    this.panel.onDidDispose(() => {
      listener.dispose()
      this.ready.finish(false)
      this.sample?.finish(false)
      this.session.dispose()
      closed()
    })
    this.panel.webview.html = webviewHtml(this.panel.webview, root)
  }
  private async receive(m: any) {
    if (!m || this.session.closed) return
    if (m.type === 'ready') {
      this.ready.finish(true)
      return
    }
    if (m.type === 'sampleReady') {
      this.sample?.finish(true)
      return
    }
    if (m.type === 'active') {
      this.active = m.id === 'demo' || this.session.clusters.some((c) => c.id === m.id) ? m.id : ''
      this.changed()
      return
    }
    if (m.type !== 'request' || !Number.isSafeInteger(m.request) || m.request < 1) return
    const response: { type: string; request: number; result?: unknown; error?: string } = {
      type: 'reply',
      request: m.request,
    }
    try {
      response.result = await this.session.request(m.body)
    } catch (e) {
      response.error = safeMessage(e)
    }
    if (!this.session.closed) await this.panel.webview.postMessage(response)
  }
  async send(command: string, params: Record<string, string> = {}) {
    this.panel.reveal(undefined, false)
    if (!(await this.ready.promise) || this.session.closed) return false
    return this.panel.webview.postMessage({ type: 'command', command, ...params })
  }
  async showSample() {
    if (this.sample) return this.sample.promise
    const signal = (this.sample = waitForSignal())
    try {
      if (!(await this.send('sample'))) return false
      const ok = await signal.promise
      if (!ok && !this.session.closed)
        void window.showErrorMessage('The sample could not load. Close the KubeDeck tab and try again.')
      return ok
    } finally {
      signal.finish(false)
      this.sample = undefined
    }
  }
  async access() {
    if (!workspace.isTrusted || !this.session.clusters.length) {
      void window.showInformationMessage(
        'Add a trusted kubeconfig in a trusted window first. The offline sample is always read-only.',
      )
      return
    }
    if (!this.session.writes) {
      const consent = await window.showWarningMessage(
        'Enable writes for this KubeDeck tab?',
        {
          modal: true,
          detail:
            'This allows changes and pod commands on all currently loaded contexts, subject to your Kubernetes permissions. Actions require confirmation. Adding files, rescanning or closing the tab resets access.',
        },
        'Enable Writes',
      )
      if (consent !== 'Enable Writes' || this.session.closed) return
      this.session.setWrites(true)
    } else this.session.setWrites(false)
    await this.send('access')
  }
}

export function activate(context: vscode.ExtensionContext) {
  const changes = new vscode.EventEmitter<void>()
  let dashboard: Dashboard | undefined
  const update = () => changes.fire()
  const open = () => {
    if (!dashboard) {
      dashboard = new Dashboard(context, update, () => {
        dashboard = undefined
        update()
      })
      update()
    }
    return dashboard
  }
  const action = (label: string, icon: string, command: string, ...args: string[]) => {
    const item = new vscode.TreeItem(label)
    item.iconPath = new vscode.ThemeIcon(icon)
    item.command = { command: 'kubedeck.' + command, title: label, arguments: args }
    return item
  }
  const tree = window.createTreeView<vscode.TreeItem>('kubedeck.explorer', {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getTreeItem: (item) => item,
      getChildren() {
        const menu = [
          action('Open dashboard', 'dashboard', 'open'),
          action('Explore sample cluster', 'beaker', 'openSample'),
        ]
        if (workspace.isTrusted) {
          menu.push(action('Add local kubeconfig…', 'add', 'addContext'))
          for (const c of dashboard?.session.clusters || []) {
            const row = action(
              c.context,
              dashboard?.active === c.id ? 'check' : 'server-environment',
              'selectContext',
              c.id,
            )
            row.description = c.source
            row.tooltip = c.context + ' · ' + c.source
            menu.push(row)
          }
        }
        if (dashboard?.session.clusters.length) {
          menu.push(action('Compare clusters', 'diff', 'view', 'compare'))
          menu.push(
            dashboard.session.writes
              ? action('Return to read-only', 'unlock', 'session')
              : action('Enable writes…', 'lock', 'session'),
          )
        }
        if (dashboard?.active) {
          for (const [page, title, icon] of routes) menu.push(action(title, icon, 'view', page))
        }
        return menu
      },
    },
  })
  const register = (id: string, handler: (...args: any[]) => unknown) =>
    commands.registerCommand('kubedeck.' + id, handler)
  context.subscriptions.push(
    changes,
    tree,
    workspace.onDidGrantWorkspaceTrust(() => {
      update()
      void dashboard?.send('access')
    }),
    register('open', () => open().send('navigate', { page: 'fleet' })),
    register('openSample', () => open().showSample()),
    register('refresh', () => open().send('refresh')),
    register('search', () => open().send('search')),
    register('console', () => open().send('console')),
    register('addContext', () => open().send('pick')),
    register('session', () => open().access()),
    register('view', (page: string) => {
      if (page === 'compare' || routes.some((r) => r[0] === page)) return open().send('navigate', { page })
    }),
    register('selectContext', (id: string) => {
      if (dashboard?.session.clusters.some((c) => c.id === id)) return dashboard.send('context', { id })
    }),
    { dispose: () => dashboard?.panel.dispose() },
  )
}
