import { editorRequest, inEditor } from './editor'

// The native save dialog owns the destination. The webview only suggests a file name.
export async function saveTextFile(name: string, text: string, mime = 'text/plain'): Promise<boolean> {
  if (inEditor) {
    return (
      (await editorRequest(JSON.stringify({ id: '', action: 'saveFile', params: { name, text } }))) === true
    )
  }
  const url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500)
  }
  return true
}

// A dismissed or failed confirmation always preserves the draft.
export async function confirmChange(
  kind: 'discard' | 'replace',
  notify: (message: string, error?: boolean) => void,
): Promise<boolean> {
  if (!inEditor) {
    return window.confirm(
      kind === 'discard'
        ? 'Discard your YAML changes?'
        : 'Replace your edited manifest with the selected example?',
    )
  }
  try {
    return (await editorRequest(JSON.stringify({ id: '', action: 'confirm', params: { kind } }))) === true
  } catch {
    notify('Could not show the confirmation. Your draft was kept.', true)
    return false
  }
}
