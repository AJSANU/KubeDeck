import AppKit
import WebKit

// All cluster and file operations remain in the same loopback service used by the browser.
@MainActor
final class DesktopHost: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKScriptMessageHandler, WKDownloadDelegate {
    private let smokeTest = CommandLine.arguments.contains("--smoke-test")
    private lazy var endpoint = URL(string: smokeTest ? "http://127.0.0.1:47833/" : "http://127.0.0.1:47832/")!
    private var smokeRestarts = 0
    private var window: NSWindow!
    private var browser: WKWebView?
    private var service: Process?
    private var keepAlive: Pipe?
    private var output: Pipe?
    private var banner = Data()
    private var ready = false
    private var stopping = false
    private var restarting = false
    private var writable = false
    private var zoom = 1.0
    private let modeItem = NSMenuItem()
    private let status = NSTextField(labelWithString: "Starting KubeDeck…")

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1380, height: 860),
                          styleMask: [.titled, .resizable, .closable, .miniaturizable],
                          backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 760, height: 520)
        if let screen = window.screen {
            window.setFrame(window.constrainFrameRect(window.frame, to: screen), display: false)
        }
        window.center()
        if !smokeTest { window.setFrameAutosaveName("KubeDeck workspace") }
        let content = window.contentView!
        status.font = .systemFont(ofSize: 16, weight: .medium)
        status.textColor = .secondaryLabelColor
        status.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(status)
        NSLayoutConstraint.activate([
            status.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            status.centerYAnchor.constraint(equalTo: content.centerYAnchor)
        ])
        if !smokeTest {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        startService()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        stopService()
    }

    private func installMenu() {
        let bar = NSMenu()
        NSApp.mainMenu = bar
        func menu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            let item = bar.addItem(withTitle: title, action: nil, keyEquivalent: "")
            item.submenu = menu
            return menu
        }
        let app = menu("KubeDeck")
        app.addItem(withTitle: "About KubeDeck", action: #selector(NSApp.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Preferences…", action: #selector(preferences), keyEquivalent: ",").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "Hide KubeDeck", action: #selector(NSApp.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit KubeDeck", action: #selector(NSApp.terminate(_:)), keyEquivalent: "q")

        let session = menu("Session")
        session.autoenablesItems = false
        modeItem.target = self
        modeItem.action = #selector(changeAccess)
        session.addItem(modeItem)
        session.addItem(.separator())
        session.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let view = menu("View")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(.separator())
        view.addItem(withTitle: "Actual Size", action: #selector(resetZoom), keyEquivalent: "0").target = self
        view.addItem(withTitle: "Zoom In", action: #selector(zoomIn), keyEquivalent: "=").target = self
        view.addItem(withTitle: "Zoom Out", action: #selector(zoomOut), keyEquivalent: "-").target = self
        view.addItem(.separator())
        let full = view.addItem(withTitle: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        full.keyEquivalentModifierMask = [.command, .control]
        let windows = menu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
    }

    @objc private func preferences() {
        browser?.evaluateJavaScript("document.querySelector('button[title=\"Preferences\"]')?.click()")
    }
    @objc private func reload() { if ready { browser?.reload() } }
    @objc private func zoomIn() { setZoom(zoom + 0.1) }
    @objc private func zoomOut() { setZoom(zoom - 0.1) }
    @objc private func resetZoom() { setZoom(1) }
    private func setZoom(_ next: Double) {
        zoom = min(2, max(0.7, next))
        browser?.pageZoom = zoom
    }

    @objc private func changeAccess() {
        guard ready, !restarting, !smokeTest else { return }
        let alert = NSAlert()
        alert.messageText = writable ? "Return to read-only mode?" : "Enable changes for this session?"
        let note = writable ? "This disables resource changes and pod commands." :
            "This enables resource changes and pod commands in all connected contexts, subject to your permissions."
        alert.informativeText = note + " Restarting the local service closes managed port forwards, clears temporarily added context paths and discards unsaved changes."
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: writable ? "Restart Read-Only" : "Restart With Writes")
        guard alert.runModal() == .alertSecondButtonReturn, ready else { return }
        restartForAccessChange()
    }

    private func restartForAccessChange() {
        writable.toggle()
        restarting = true
        stopService()
    }

    private func startService() {
        restarting = false
        modeItem.isEnabled = false
        modeItem.title = writable ? "Return to Read-Only Mode…" : "Enable Writes…"
        window.title = writable ? "KubeDeck — Writes enabled" : "KubeDeck"
        status.stringValue = "Starting KubeDeck…"
        let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
        let helpers = contents.appendingPathComponent("Helpers")
        let child = Process()
        child.executableURL = helpers.appendingPathComponent("node")
        child.currentDirectoryURL = contents.appendingPathComponent("Resources")
        var args = ["dist/server.cjs", "connect", "--desktop", "--no-open", "--port", String(endpoint.port!)]
        if writable { args.append("--write") }
        for option in ["--demo", "--no-probe"] where smokeTest || CommandLine.arguments.contains(option) {
            args.append(option)
        }
        child.arguments = args
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let inherited = (env["PATH"] ?? "").split(separator: ":").filter { $0.hasPrefix("/") }.map(String.init)
        let tools = [helpers.path, "/opt/homebrew/bin", "/usr/local/bin", home + "/.local/bin", home + "/bin"]
        env["PATH"] = (tools + inherited + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]).joined(separator: ":")
        env["NODE_OPTIONS"] = nil
        env["NODE_PATH"] = nil
        child.environment = env

        // Hold the input pipe open for the lifetime of this instance, including when idle.
        let input = Pipe(), stdout = Pipe()
        child.standardInput = input
        child.standardOutput = stdout
        child.standardError = FileHandle.nullDevice
        banner.removeAll()
        keepAlive = input
        output = stdout
        service = child
        stdout.fileHandleForReading.readabilityHandler = { [weak self, weak child] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { [weak self, weak child] in
                guard let self, let child, self.service === child, child.isRunning,
                      !self.stopping, !self.restarting, !self.ready else { return }
                self.readBanner(data)
            }
        }
        child.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async { [weak self] in
                guard let self, self.service === finished else { return }
                self.output?.fileHandleForReading.readabilityHandler = nil
                self.output = nil
                self.keepAlive = nil
                self.service = nil
                if self.stopping { return }
                if self.restarting { self.startService(); return }
                self.fail(self.ready ? "KubeDeck’s local service stopped." :
                    "The local service could not start. Check whether another application is using port \(self.endpoint.port!).")
            }
        }
        do { try child.run() }
        catch {
            service = nil
            stdout.fileHandleForReading.readabilityHandler = nil
            fail("The bundled runtime could not start. Reinstall the complete KubeDeck app.")
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self, weak child] in
            guard let self, let child, self.service === child, !self.stopping, !self.restarting else { return }
            if !self.ready || self.smokeTest { self.fail("KubeDeck did not finish starting in time.") }
        }
    }

    private func readBanner(_ bytes: Data) {
        banner.append(bytes.prefix(4096))
        if banner.count > 4096 { fail("The bundled runtime sent an unexpected startup response."); return }
        guard let newline = banner.firstIndex(of: 10) else { return }
        let line = String(decoding: banner[..<newline], as: UTF8.self)
        let mode = writable ? "writes enabled" : "read-only"
        let origin = endpoint.absoluteString.dropLast()
        let pieces = line.components(separatedBy: "  ·  ")
        guard pieces.count == 4, pieces[0] == "KubeDeck", pieces[1] == origin,
              pieces[2].hasSuffix(" contexts"), pieces[3] == mode else {
            fail("The local service did not confirm its address and access mode.")
            return
        }
        ready = true
        modeItem.isEnabled = !smokeTest
        openWorkspace()
    }

    private func stopService() {
        ready = false
        modeItem.isEnabled = false
        browser?.stopLoading()
        browser?.configuration.userContentController.removeAllScriptMessageHandlers()
        browser?.removeFromSuperview()
        browser = nil
        try? keepAlive?.fileHandleForWriting.close()
        keepAlive = nil
        if let service, service.isRunning { service.terminate() }
    }

    private func fail(_ reason: String) {
        guard !stopping else { return }
        stopping = true
        stopService()
        if smokeTest {
            fputs("KubeDeck smoke test failed. \(reason)\n", stderr)
            exit(1)
        }
        let alert = NSAlert()
        alert.messageText = "Unable to open KubeDeck"
        alert.informativeText = reason + " Quit and reopen KubeDeck to try again."
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Quit")
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func openWorkspace() {
        let configuration = WKWebViewConfiguration()
        if smokeTest { configuration.websiteDataStore = .nonPersistent() }
        let scripts = configuration.userContentController
        scripts.add(self, name: "chooseConfig")
        // Native clipboard writes normally work on loopback. Supply a write-only fallback
        // for WebKit versions which do not expose the Clipboard API on local HTTP origins.
        scripts.add(self, name: "copyText")
        scripts.addUserScript(WKUserScript(source: """
            if (!navigator.clipboard?.writeText) {
                Object.defineProperty(navigator, 'clipboard', { value: {
                    writeText: async text => {
                        if (!navigator.userActivation?.isActive) throw new Error('Copy requires a user action.')
                        window.webkit.messageHandlers.copyText.postMessage(String(text))
                    }
                } })
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let content = window.contentView!
        let view = WKWebView(frame: content.bounds, configuration: configuration)
        view.autoresizingMask = [.width, .height]
        view.pageZoom = zoom
        view.navigationDelegate = self
        view.uiDelegate = self
        content.addSubview(view)
        browser = view
        window.makeFirstResponder(view)
        view.load(URLRequest(url: endpoint))
    }

    private func local(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == endpoint.scheme && url.host == endpoint.host && url.port == endpoint.port &&
            url.user == nil && url.password == nil
    }

    private func trusted(_ frame: WKFrameInfo) -> Bool {
        let source = frame.securityOrigin
        return ready && frame.isMainFrame && source.protocol == endpoint.scheme &&
            source.host == endpoint.host && source.port == endpoint.port && service?.isRunning == true
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard ready, webView === browser, service?.isRunning == true, let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        if action.shouldPerformDownload && trusted(action.sourceFrame) &&
            url.absoluteString.hasPrefix("blob:" + endpoint.absoluteString) {
            decisionHandler(.download)
        } else if local(url) && action.targetFrame?.isMainFrame == true && ["/", "/index.html"].contains(url.path) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === browser && ready && (error as NSError).code != NSURLErrorCancelled {
            fail("The desktop window could not load the local workspace.")
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === browser && ready { webView.reload() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard webView === browser, trusted(frame) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Continue")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertSecondButtonReturn) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let view = browser, message.webView === view, trusted(message.frameInfo) else { return }
        if message.name == "copyText", let text = message.body as? String {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return
        }
        guard message.name == "chooseConfig", window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "Choose a trusted kubeconfig"
        panel.prompt = "Choose"
        panel.message = "KubeDeck reads the selected file on this Mac."
        panel.showsHiddenFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        let directory = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".kube")
        if FileManager.default.fileExists(atPath: directory.path) { panel.directoryURL = directory }
        panel.beginSheetModal(for: window) { [weak self, weak view] response in
            guard response == .OK, let path = panel.url?.path, let self, let view,
                  self.browser === view, self.ready, self.local(view.url) else { return }
            view.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('kubedeck:config', {detail: path}))",
                arguments: ["path": path], in: nil, in: .page, completionHandler: nil)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.title = "Export from KubeDeck"
        panel.message = "Save to a new file. Exported data may contain private information."
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { completionHandler(nil); return }
            guard !FileManager.default.fileExists(atPath: url.path) else {
                completionHandler(nil)
                self.exportError("Choose a different name to avoid replacing an existing file.")
                return
            }
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled { exportError("Choose a writable location and try again.") }
    }

    private func exportError(_ reason: String) {
        let alert = NSAlert()
        alert.messageText = "Export could not be saved"
        alert.informativeText = reason
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    // Packaging QA probes the offline workspace and never requests a live context.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smokeTest, webView === browser else { return }
        let expectedMenu = writable ? "Return to Read-Only Mode…" : "Enable Writes…"
        guard modeItem.menu?.title == "Session", modeItem.title == expectedMenu,
              modeItem.target === self, modeItem.action == #selector(changeAccess),
              writable == (smokeRestarts == 1) else {
            fail("The desktop Session menu does not match the current mode.")
            return
        }
        webView.callAsyncJavaScript("""
            async function waitFor(selector) {
                for (let i = 0; i < 75; i++) {
                    const el = document.querySelector(selector)
                    if (el) return el
                    await new Promise(resolve => setTimeout(resolve, 80))
                }
                throw new Error('Missing UI')
            }
            await waitFor('.statgrid')
            if (document.documentElement.dataset.palette !== 'plum') return false
            if ((await waitFor('.local-note small')).textContent !== expectedStatus) return false
            if (!window.webkit.messageHandlers.chooseConfig) return false
            if (restarted) return true
            document.querySelector('button[title=Preferences]').click()
            const card = await waitFor('button[aria-label=Ocean]')
            card.click()
            await waitFor('html[data-palette=ocean]')
            document.querySelector('.ap-footer button').click()
            await new Promise(resolve => setTimeout(resolve, 50))
            const nav = Array.from(document.querySelectorAll('.sidebar .nav-item')).find(n => n.textContent.trim() === 'Nodes')
            nav.click()
            const logs = await waitFor('.rb-log-link')
            logs.click()
            await waitFor('.np-logs pre')
            return true
            """, arguments: ["expectedStatus": writable ? "Changes enabled" : "Read-only access",
                             "restarted": smokeRestarts > 0], in: nil, in: .page) { [weak self] result in
                guard let self else { return }
                guard case .success(let value) = result, value as? Bool == true else {
                    self.fail("The offline React dashboard or file picker bridge was unavailable.")
                    return
                }
                // The test service always has --desktop --demo --no-probe and an empty catalog.
                if self.smokeRestarts < 2 {
                    self.smokeRestarts += 1
                    self.restartForAccessChange()
                    return
                }
                print("KubeDeck smoke test passed. Verified Plum, node logs, Session menu and both offline mode transitions in WebKit.")
                NSApp.terminate(nil)
            }
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = DesktopHost()
    application.setActivationPolicy(.regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
