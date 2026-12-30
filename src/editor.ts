// Only the VS Code build acquires a host API. Keep the capability private to this module.
declare function acquireVsCodeApi(): { postMessage(value: unknown): void }
export const inEditor = import.meta.env.MODE === 'vscode'
const host = inEditor ? acquireVsCodeApi() : undefined
type Pending = { resolve: (value: any) => void; reject: (reason: Error) => void; timer: number }
const pending = new Map<number, Pending>()
let sequence = 0
if (inEditor) void import('./editor.css')
if (host) {
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'reply') return
    const entry = pending.get(data.request)
    if (!entry) return
    pending.delete(data.request)
    window.clearTimeout(entry.timer)
    if (data.error) entry.reject(new Error(data.error))
    else entry.resolve(data.result)
  })
}

export function editorRequest(body: string): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!host) return reject(new Error('VS Code is unavailable.'))
    const request = ++sequence
    const timer = window.setTimeout(() => {
      pending.delete(request)
      reject(new Error('KubeDeck timed out. Refresh the view before retrying.'))
    }, 155000)
    pending.set(request, { resolve, reject, timer })
    host.postMessage({ type: 'request', request, body })
  })
}

export function reportEditorState(state: 'ready' | 'sampleReady' | 'active', id?: string) {
  host?.postMessage({ type: state, id })
}
