// Exposed only by KubeDeck’s native window. No configuration content crosses the bridge.
type WebKitWindow = Window & {
  webkit?: { messageHandlers?: { chooseConfig?: { postMessage: (v: null) => void } } }
}
export const configPicker = (window as WebKitWindow).webkit?.messageHandlers?.chooseConfig
