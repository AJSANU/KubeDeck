# KubeDeck

[☕ Buy Me a Coffee](https://buymeacoffee.com/kubedeck)

A local Kubernetes workspace for macOS, the browser and VS Code. Inspect workloads, follow logs, compare deployments and trace service traffic across clusters.

**[kubedeck.in](https://kubedeck.in/)** · [Features](https://kubedeck.in/features/) · [Installation guide](https://kubedeck.in/installation/) · [kubectl commands](https://kubedeck.in/commands/)

[![Download the latest KubeDeck DMG for macOS](docs/download-macos.svg)](https://github.com/AJSANU/KubeDeck/releases/latest/download/KubeDeck-macOS-arm64.dmg) [![Install KubeDeck from the VS Code Marketplace](docs/install-vscode.svg)](https://marketplace.visualstudio.com/items?itemName=kubedeck.kubedeck)

**Apple silicon · macOS 14 or later** · [Installation](#install-the-desktop-app) · [SHA-256 checksum](https://github.com/AJSANU/KubeDeck/releases/latest/download/KubeDeck-macOS-arm64.dmg.sha256) · [Release notes](https://github.com/AJSANU/KubeDeck/releases/latest) · [Contribute](#contributing)

## Install in VS Code

KubeDeck runs in **VS Code Desktop 1.96 or later**. You can use it independently of the Mac app.

1. Open [KubeDeck on the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=kubedeck.kubedeck) and click **Install**. If your browser asks to open VS Code, allow it.
2. In VS Code, select **Install** on the extension page. You can also find it by searching for `@id:kubedeck.kubedeck` in the Extensions view.
3. Select **KubeDeck** in the Activity Bar, or open the Command Palette and run **KubeDeck: Explore Sample Cluster**. The offline sample needs no credentials. Try **Workloads → Pods → CrashLoopBackOff**, then open **Logs** and select **Previous**.
4. For live data, install `kubectl` and any required authentication helper locally. In a trusted window, run **KubeDeck: Add Local Kubeconfig**, select one or more trusted files and review any credential helpers. Check only the files you trust for this tab. Choose **Connect** beside one context or **Connect all** to check the selection and retry matching local tunnels. Install Helm for chart operations.

Use **KubeDeck: Search** to find a resource or **KubeDeck: Open kubectl Console** for read-only commands. Sessions start read-only. **KubeDeck: Change Session Access** lets you enable changes for the loaded contexts after confirmation. Closing the dashboard clears file selections, stops managed forwards and resets access. Restricted Mode allows only the offline sample.

The extension reads selected configs locally and leaves your terminal's current context unchanged. Live requests use your local tools and their configured endpoints. Review the [extension guide](vscode/README.md) for credential helpers and session controls.

<details>
<summary>Preview the VS Code dashboard</summary>

![KubeDeck in VS Code with local file selection, an offline sample and the kubectl reference](docs/vscode-welcome.png)

</details>

### Install from the command line

If the VS Code CLI is on your path, you can install directly from the Marketplace.

```sh
code --install-extension kubedeck.kubedeck
```

### Build the VSIX

Use Node.js 22.12 or later and npm. Run these commands from the root of a Git checkout containing the extension.

```sh
npm ci
npm ci --prefix vscode --ignore-scripts
npm run package:vscode
```

The package is written to `release/KubeDeck-0.1.1.vsix`. In VS Code, choose **Extensions → … → Install from VSIX…** and select the file, or run the following command.

```sh
code --install-extension release/KubeDeck-0.1.1.vsix --do-not-sync
```

To verify the dashboard after building, run `npm run test:vscode` with Chrome installed. It exercises the bundled interface using synthetic data.

## Install the desktop app

1. **Download** the [latest DMG](https://github.com/AJSANU/KubeDeck/releases/latest/download/KubeDeck-macOS-arm64.dmg) and [checksum file](https://github.com/AJSANU/KubeDeck/releases/latest/download/KubeDeck-macOS-arm64.dmg.sha256) into the same folder.
2. **Verify the download.** If you saved both files in Downloads, open Terminal and run the following commands. Continue only if the result is `KubeDeck-macOS-arm64.dmg: OK`.

   ```sh
   cd "$HOME/Downloads"
   shasum -a 256 -c KubeDeck-macOS-arm64.dmg.sha256
   ```

3. **Install** by opening the DMG and dragging **KubeDeck** into **Applications**. Eject the disk image.
4. **Launch KubeDeck** from Applications. Choose **Explore sample cluster** for an offline tour. The app includes its own runtime, so you can close Terminal.

### If macOS blocks KubeDeck

The current community build is ad hoc signed. Apple has not notarized it. The checksum verifies file integrity, but it cannot establish that the app is safe.

If macOS says it cannot verify the developer, proceed only if you trust the source and your device policy permits it.

1. Try opening **KubeDeck** from Applications once, then dismiss the warning.
2. Open **System Settings → Privacy & Security** and scroll to **Security**.
3. Find the message for **KubeDeck**, click **Open Anyway** if available and confirm when prompted. macOS may ask you to authenticate.

**Stop if macOS reports malware, damage or tampering.** Leave Gatekeeper enabled. If your organization manages your Mac and the option is unavailable, contact your administrator. See [Apple’s guidance on opening apps](https://support.apple.com/en-us/102445).

### Connect your first cluster

Install `kubectl` and any credential helper your cluster uses, then sign in locally. Install Helm separately for chart management. Choose **Clusters → Add context → Choose file**, select a trusted kubeconfig, check its local path and click **Add context**. See [Add a kubeconfig and visualize it](#add-a-kubeconfig-and-visualize-it) for the full walkthrough.

KubeDeck starts **read-only**. Switching modes restarts the local service, closes managed forwards, clears temporary context paths and discards unsaved edits. See [Enable writes for one session](#enable-writes-for-one-session). Quit with **⌘ Q** to stop the app and its local service.

![KubeDeck overview with synthetic workloads and resource charts](docs/overview.png)

*The screenshot uses the offline sample. Your live workspace reflects the permissions of your current identity.*

The desktop app uses `127.0.0.1:47832`. The browser version uses `127.0.0.1:47831`. Both can run on the same Mac. Finder may have a different environment from your shell. The desktop launcher also searches `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin` and `~/bin`. If a required tool is missing, install it in an accessible tools directory and restart the app. To remove the app, quit it and move KubeDeck from Applications to Trash. Your cluster files remain in place.

## Appearance

New profiles start in **Plum**, the dark purple theme. Existing profiles keep their saved theme. Open **Preferences → Appearance**, use the palette button in the toolbar or press **⌘ ,** in the Mac app. Choose Lagoon, Ocean, Sand, Midnight, Plum or High contrast. The moon and sun button switches between the most recently selected light and dark palettes. **Follow system** tracks the operating system appearance. Selecting the opposite brightness manually switches off automatic changes.

Choose Inter, System default or Rounded. Adjust the interface from 11 to 17 px and logs and code from 10 to 20 px. Changes preview immediately. Compact tables and reduced motion are available separately. **Reset appearance** restores Plum, Inter at 13 px and 12 px for code, along with the default spacing and motion settings. Each local browser profile and the desktop app keep their own display settings.

![Appearance preferences with theme previews and font controls](docs/appearance.png)

## Run from source on macOS or Linux

### 1. Check your tools

Use macOS or Linux with a POSIX shell, Node.js 20.19 or newer, npm and kubectl. Install Helm 3 or later for the chart and release views. Connections that use an external credential helper also need that helper, an active local session and the usual network access. Private endpoints may require a tunnel.

```sh
node --version
npm --version
kubectl version --client
helm version --short
```

On macOS with Homebrew, install any missing tools with `brew install node kubectl helm`. A compatible Helm executable already installed with a desktop client can also be detected on macOS.

### 2. Start the app

In a terminal at the root of this checkout, run one command.

```sh
./kubedeck connect
```

On the first run, the launcher installs locked dependencies with `npm ci`, builds the UI and starts the local server. Later launches reuse the build until source files change. The first installation needs access to your npm registry. Open [127.0.0.1:47831](http://127.0.0.1:47831) if the browser does not open automatically. Keep the terminal open. Press **Ctrl+C** to stop the server and its managed forwards.

To use `kubedeck connect` from any directory, add the checkout to the current shell's PATH once.

```sh
export PATH="$PWD:$PATH"
kubedeck connect
```

For a permanent shortcut, add the equivalent export with the absolute checkout path to your shell profile. You can also run `npm run connect` from the project directory. No package publishing or remote account is required.

## Add a kubeconfig and visualize it

These steps cover the desktop and browser apps. For the editor, use [Add Local Kubeconfig in VS Code](#install-in-vs-code).

1. Store a **trusted** kubeconfig outside this repository, for example `~/.kube/demo-lab`. Leave its CA, credential files and any relative paths together. Restrict the file to your account with `chmod 600 "$HOME/.kube/demo-lab"`.
2. Check the contexts and network access in a terminal. These commands leave the global current context unchanged.

   ```sh
   kubectl --kubeconfig "$HOME/.kube/demo-lab" config get-contexts
   kubectl --kubeconfig "$HOME/.kube/demo-lab" --context YOUR_CONTEXT get --raw=/version
   ```

3. In **Clusters**, click **Rescan**. For a file outside the default scope, use **Add context**, enter an absolute path or a path beginning with `~/`, and choose **Add context**. The app reads the file on this machine. Only the path is passed to the loopback service. There is no upload form.
4. Select a region or filter by connection type or environment. Click **Connect** or **Open** beside the matching context. Click the row itself to see the source basename, namespace, route, context ID and any connection error. Star a context to pin it.
5. **Overview** shows pod readiness, deployment status, events and CPU/memory when available. Enable auto refresh and choose **History** on the usage chart to build a local trend for up to an hour. Select a namespace, open **Workloads → Pods**, choose a row, then inspect **Events**, **Logs**, **YAML** or **Describe**. For a managed context with a configured namespace, KubeDeck starts inside that namespace.
6. Use **Topology** to follow a Service selector to its pods, **Health signals** for related failures, and **GPU planner** to simulate moving workloads off a node. These are read-only analyses. Trailing or partial data, missing permissions and scheduling constraints can affect conclusions.

**Adding paths permanently.** Paths added in the UI last for this server session. Use a repeated `--config` option for files or folders on subsequent launches. An explicit path bypasses the default name filter. The normal search inspects regular files in the top level of `~/.kube` and locations named by `KUBECONFIG`. Caches, backup files and subdirectories are skipped. Use `--all-contexts` to include every valid local context regardless of its name. A file must contain at least one valid context and cluster reference. Multiple contexts in one file are supported.

```sh
./kubedeck connect --config "$HOME/private/team-cluster" --config "$HOME/private/extra-contexts"
./kubedeck list
./kubedeck connect --context YOUR_UNIQUE_CONTEXT_ID
```

## Connection options

| Command | Behavior |
| --- | --- |
| `./kubedeck connect` | Discover contexts matching the default workspace filter. Check API versions in the background, four at a time. |
| `./kubedeck connect --no-probe` | Start without contacting any clusters until you select one or use Connect all. |
| `./kubedeck connect --all-contexts` | Show every discovered local context. Automatic checks are off by default in this mode. |
| `./kubedeck connect --all-contexts --all` | Explicitly check every discovered context. |
| `./kubedeck connect --port 47834 --no-open` | Use another loopback port without launching a browser. |
| `./kubedeck connect --demo` | Open a synthetic, read-only cluster. No cluster is contacted on startup. |
| `./kubedeck connect --write` | Enable permitted change controls and pod commands. Review the safety notes below. |

A green connection means that the API version request succeeded. It does not guarantee access to every resource. Different kubeconfigs can describe the same cluster. Counts on the Clusters page represent contexts.

### Private routes and local sign-in

KubeDeck passes the selected file and context explicitly to kubectl and Helm. It never runs `kubectl config use-context`. Existing loopback listeners are reused. After a failed direct check, a supported managed context can use a successful peer's HTTPS loopback endpoint **only** if the validated cluster identifier, region and embedded CA match. The original context and credentials remain in use. Inspect **Verified tunnel** to see the selected peer. Certificate verification stays enabled for these retries.

For automatic SSH startup, use a trusted alias from your SSH configuration and a local JSON file **outside the checkout**, such as `~/.kubedeck/tunnels.json`. Use the unique context ID from `./kubedeck list`. Replace the placeholders with your approved route. The destination host is reachable from the jump host.

```json
{
  "YOUR_CONTEXT_ID": {
    "jump": "my-approved-jump-alias",
    "host": "cluster-api.internal.example",
    "port": 6443,
    "tlsServerName": "cluster-api.internal.example"
  }
}
```

```sh
export KUBEDECK_TUNNELS="$HOME/.kubedeck/tunnels.json"
./kubedeck connect
```

Verify the SSH alias and host key normally before using it. SSH uses batch mode, checks host keys and binds a private loopback port. Managed SSH forwards stop with KubeDeck. Externally opened tunnels remain yours. KubeDeck cannot infer an unavailable jump host, replace an expired interactive sign-in or grant missing permissions.

Kubeconfigs may run credential plugins. A known local session helper is validated automatically. For a different plugin, inspect the entire file and its executable first. Allow only a file you have verified, using its canonical absolute path in `KUBEDECK_TRUSTED_CONFIGS` (colon-separated on macOS/Linux). Avoid blanket trust, disabled TLS checks and untrusted paths.

## On-call workflows

| Goal | Where to go |
| --- | --- |
| Trace a failing workload | **Health signals** groups current symptoms and events. Check the suggested evidence and open the affected pod. |
| Follow multiple replicas | **Logs** → filter pods → select up to six sources → **Start logs**. Filter severity, text and time. Pause or export the visible lines. |
| Check node removal | **GPU planner** → choose a GPU node → review free devices, pending requests, possible placements, disruption budgets and unknowns. A fit is an estimate, never approval to drain. |
| Compare a rollout | **Compare clusters** → choose both contexts and namespaces → **Compare**. Inspect image, replica, readiness, service and selector drift. Export a filtered CSV if needed. |
| Inspect custom kinds | **Custom resources → API explorer** lists resources exposed by the cluster. Select a kind to open its table. |
| Debug service reachability | Inspect **Network → Services** and **Topology**. Start a loopback port forward from an eligible resource. Stop it under **Network → Port forwards**. |
| Check access | **Access control → Permissions** runs scoped permission checks. A managed namespace may restrict these checks. |
| Inspect charts | **Helm** lists releases, history and values. Chart search reads the local Helm repository cache. Configure trusted repositories separately. |

### Filter by namespace

- On **Clusters**, **All namespaces** filters contexts by the namespace configured in each local kubeconfig. This filter needs no cluster query.
- Inside a cluster, open the namespace filter beside **Refresh**. Type part of a name, use the arrow keys and press **Enter**. Click a namespace label in any resource table to narrow the view directly. **Namespaces → View pods** opens the pods in that namespace.
- The selection follows you across workloads, metrics, logs, events, Helm and the kubectl panel. Each context remembers its last selection while this tab stays open. Choose **All namespaces** to clear the filter where available. Cluster-wide resources such as nodes keep their full scope.
- A managed context starts in its configured namespace. When discovery is restricted, type the full name of another namespace you can access and choose **Use**. Kubernetes still enforces your permissions. If you need to update the list, click **Refresh**.

### Pod and workload actions

![Pod actions filtered by restart status using offline sample data](docs/pod-actions.png)

In **Workloads → Pods**, click the log icon for container logs or **⋯** for the actions menu. The **Actions** column stays visible while you scroll sideways. You can also open a row and choose **Actions** in its details panel.

| Resource | Actions |
| --- | --- |
| Pods | View logs, events, description and YAML, copy the name or forward a port. Write mode adds container commands, eviction and deletion. |
| Deployments | View rollout history or forward a port. Write mode adds scaling, pause, resume, restart, rollback and deletion. |
| StatefulSets and DaemonSets | View rollout history. Write mode adds restart and rollback. StatefulSets also support scaling. |
| CronJobs | Suspend or resume future runs in write mode. Running jobs continue during suspension. Missed runs may start when resumed. |
| Nodes | Inspect conditions and capacity. Write mode adds cordon, uncordon and drain. |

### Enable writes for one session

**Mac app**

1. Save any edits and note your temporary context paths and managed port forwards. Switching modes restarts the local service, clears those paths and stops those forwards.
2. Click the KubeDeck window. Move the pointer to the top edge of the screen if the macOS menu bar is hidden. Choose **Session → Enable Writes…** next to the KubeDeck menu.
3. Review the warning and click **Restart With Writes**. Check for **Changes enabled** at the bottom left. This applies to every connected context. Kubernetes still enforces your existing permissions. The offline sample remains read-only.
4. To switch back, choose **Session → Return to Read-Only Mode… → Restart Read-Only** or quit and reopen KubeDeck.

**Browser**

The native Session menu appears only in the desktop app. Stop the browser server with **Ctrl+C**, then start it from the checkout with the following command.

```sh
./kubedeck connect --write
```

Open the target again, check its context and namespace, then type the exact resource name to confirm a change. A row shortcut reloads the object first and blocks the operation if its identity changed. Return to read-only mode by restarting with `./kubedeck connect`.

**Evict pod** checks disruption budgets and includes the selected pod’s UID. If Kubernetes rejects the eviction, KubeDeck shows the error and stops. Direct **Delete** bypasses disruption budgets. A controller may replace a removed pod, while an unmanaged pod may be lost. To restart a deployment’s replicas in sequence, use **Restart rollout** on that deployment and review its update strategy.

### Connect to a node or view its logs

Open **Nodes** and use the terminal or log icon on a row. The **⋯** menu and details panel offer the same views.

- **Pods** lists pods assigned to this node in the selected namespace. Search the list or choose **Logs** beside a pod to inspect its containers, follow current output or check the previous instance. Use **← Scheduled pods** to return.
- **Node logs** reads up to 100, 250, 500 or 1,000 lines from kubelet, containerd, kube-proxy or CRI-O. You can refresh, filter locally and copy matching lines. These are node-wide logs across namespaces. The service must run on the node, the kubelet must support [system log queries](https://kubernetes.io/docs/concepts/cluster-administration/system-logs/), and your identity needs the relevant node proxy access. Some clusters return a directory listing or deny access. KubeDeck will offer the scheduled pod logs instead. Avoid granting broad node proxy permissions just to enable this view.
- **Connect** uses an existing, trusted SSH host alias. There is no automatic SSH login. The read-only view lets you copy a mapped command. Opening Terminal from KubeDeck on macOS requires write mode, an explicit confirmation and an unchanged node UID and alias. Terminal handles host verification and authentication. Closing KubeDeck does not close an external Terminal session.

To configure SSH, verify your approved host alias and known host key in your regular SSH setup. Use `StrictHostKeyChecking yes` for the alias. Choose **Nodes → Connect → Copy SSH mapping** to get the current context ID and node name. Replace the example alias below and **merge** the entry into `~/.kubedeck/nodes.json`. Create its parent folder with `mkdir -p "$HOME/.kubedeck"` if necessary.

```json
{
  "YOUR_CONTEXT_ID": {
    "YOUR_NODE_NAME": "my-approved-node-alias"
  }
}
```

Keep the file outside the checkout, owned by your user, and set `chmod 600 "$HOME/.kubedeck/nodes.json"`. Use a regular file without symlinks. Each alias must match the intended node. Never put passwords, keys or tokens here. You can provide a different absolute path using `KUBEDECK_NODE_SSH` in the launching process. Click **Retry** to reload the mapping. For managed clusters without node access, use pod logs within your authorized namespace.

![Sample node service logs displayed in the Plum theme](docs/node-logs.png)

### kubectl reference and keyboard shortcuts

The **kubectl** button in the upper right toggles the right-hand reference panel. Search commands, enter a resource name, then copy or run a command. **Run** uses the selected cluster. Commands copied to an external terminal use that terminal's context, so verify the target there first.

| Shortcut | Action |
| --- | --- |
| **⌘ K** or **Ctrl K** | Search views, local contexts and recently loaded resources |
| **⌘ J** or **Ctrl J** | Open the read-only command console |
| **/** | Focus search inside a resource table |
| **Esc** | Close the active dialog or inspector |
| **↑ / ↓** | Recall console commands within the current panel session |

The console supports a bounded set of `get`, `describe`, `logs`, `top`, `auth can-i` and `rollout history` commands. Use the inspector's **Exec** tab in write mode for individual container commands. The console does not open a host shell.

## Safety and data handling

- The desktop and browser apps listen on `127.0.0.1` only. The VS Code extension uses the editor message channel and starts no HTTP server. API requests require the expected host, origin and a per-launch session token. Static files are served from a restricted build directory. Runtime assets, icons and fonts are local.
- The app reads kubeconfigs in place. Their contents, private keys and authentication tokens are never sent to a hosted service by KubeDeck. kubectl, Helm, SSH and trusted authentication helpers communicate with the configured endpoints as needed. The server does not record cluster dumps, logs or console history on disk. The browser reuses redacted list and usage results for up to seven seconds between views. A manual refresh bypasses this cache.
- Default mode blocks cluster mutations and pod exec. Local-only port forwards, authorization checks and supported server dry runs are available as permitted by the cluster. A port forward gives local processes access to its target until stopped.
- In write mode, check the context, namespace and exact resource name before confirming. Supported changes include scaling, rollout restart and rollback, cordon, uncordon, drain, deletion, restricted single-resource YAML changes, Helm release changes and individual pod commands. Editing hides unsafe or redacted objects. Server dry runs still send the proposed workload manifest to the selected API.
- Secret and ConfigMap payloads, literal environment values and common credential fields are masked. Logs and arbitrary custom resources can still contain sensitive material. Review any exports before sharing. Local storage is used for display preferences and pinned context IDs. SSH alias mappings stay in a separate local file.
- Keep all kubeconfigs outside the project. Ignore rules cover local references, provider-specific filenames, standard kubeconfig patterns, credential files, tunnels and generated artifacts. Run `npm run privacy` to check the working tree. Ignoring a filename does not remove files that were previously tracked or forcibly added.

## Troubleshooting

| Symptom | Next check |
| --- | --- |
| Context missing | Check `kubectl --kubeconfig PATH config get-contexts`. Try **Add context** for names outside the default filter. A file with no contexts needs a corrected export. |
| Local authentication failed | Renew the session for the profile used by that kubeconfig, then click **Retry**. Never paste tokens into the UI. |
| Refused connection or timeout | Confirm the intended API is still active, connect to the required network and check the local tunnel mapping. |
| TLS verification error | Confirm the server, trusted CA and tunnel destination. Obtain a current kubeconfig if needed. |
| Nodes, metrics or events are missing | Check resource permissions, namespace scope and metrics API availability. The app keeps accessible views usable. |
| Helm search is empty | Check `helm repo list` and refresh your trusted local repository index if appropriate. |
| Port already used | Stop the previous server or set a different `--port`. Refresh the browser after restarting the server. |

## Build an installer for teammates

Build on an Apple silicon Mac with the developer command line tools, Node.js, npm, git and a graphical session. Offline verification uses loopback port 47833. Both the installed app and the browser app can stay open.

```sh
npm ci
npm run package:mac
```

The build checks TypeScript and privacy rules, verifies a pinned Node.js 24 archive, compiles the native window and icon, bundles the service and selected web assets, and starts the packaged app in an isolated offline test. It then produces a disk image and SHA-256 file in `release/`. Only the verified runtime and built app files, licenses and installation information are packaged. No kubeconfigs, SSH mappings, authentication tools, developer checkout or cluster dumps are included. The runtime download is cached under the ignored `dist/runtime/` directory.

The default build is ad hoc signed for local testing. For distribution outside your Mac, follow your team's software release process. A release owner can set `KUBEDECK_SIGN_IDENTITY` to their authorized Developer ID Application identity before building. That mode uses the hardened runtime and requests a signing timestamp. The build does not submit anything for notarization or publish releases. Complete [Apple’s notarization and stapling process](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) through your authorized release workflow, test on a second Mac and regenerate the checksum after any change to the image.

### Publish a desktop release

1. Build from the reviewed commit. Check the app signature and inspect the disk image. For a Developer ID build, complete notarization and stapling before calculating the checksum. For an ad hoc build, disclose its signing status and any first-launch restrictions in the release notes.
2. Keep the filenames below consistent across releases so the README button always downloads the latest DMG. Run these commands from the project root after the image is final.

   ```sh
   version="$(node -p 'require("./package.json").version')"
   cd release
   cp "KubeDeck-${version}-macOS-arm64.dmg" KubeDeck-macOS-arm64.dmg
   shasum -a 256 KubeDeck-macOS-arm64.dmg > KubeDeck-macOS-arm64.dmg.sha256
   shasum -a 256 -c KubeDeck-macOS-arm64.dmg.sha256
   ```

3. On GitHub, choose **Releases → Draft a new release**. Use a version tag matching the package version at the exact commit used for the build. List the required macOS version and processor.
4. Attach `KubeDeck-macOS-arm64.dmg` and `KubeDeck-macOS-arm64.dmg.sha256`. Publish as the latest stable release, then test the README download and checksum links in a signed-out browser.

## Contributing

Found a bug or have an idea? [Search or open an issue](https://github.com/AJSANU/KubeDeck/issues). Documentation fixes, tests and code changes are welcome.

Follow the [contribution guide](CONTRIBUTING.md) to fork KubeDeck, run the sample cluster, test your changes and open a pull request against `main`. Use only synthetic data in examples and screenshots. Keep local configs, credentials and real cluster logs out of GitHub.

## Development and verification

```sh
npm ci
npm run check
npm run build
npm test
npm run privacy
```

The automated suite uses in-memory fixtures, temporary local configurations and mock loopback APIs. Build first so the HTTP test can run. It requires kubectl. Run `npm run test:actions` after building to exercise write controls against an isolated browser fixture with no cluster access. For browser smoke tests, start KubeDeck in one terminal and run `npm run test:browser` in a second terminal with Chrome installed. The optional live test takes context source basenames and performs only read operations on the chosen clusters.

```sh
node tests/live.cjs FIRST_FILE_BASENAME SECOND_FILE_BASENAME
```

The UI uses React and TypeScript. The Mac window uses AppKit and WebKit. The local Node.js server uses the installed CLIs. No cloud backend is required. The VS Code extension runs the same Kubernetes operations inside the local extension host.

## License

KubeDeck is licensed under the [Apache License, Version 2.0](LICENSE). Third-party dependencies retain their own licenses. The bundled Inter typeface is distributed under the [SIL Open Font License](docs/Inter-LICENSE.txt).
