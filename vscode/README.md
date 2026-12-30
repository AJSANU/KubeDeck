# KubeDeck for VS Code

Inspect Kubernetes workloads, follow logs and troubleshoot scheduling problems from a local editor tab. Start with an offline cluster or choose the kubeconfigs you trust. The extension runs in VS Code Desktop 1.96 or later and uses your local tools.

**[kubedeck.in](https://kubedeck.in/)** · [VS Code installation guide](https://kubedeck.in/installation/#vscode) · [kubectl commands](https://kubedeck.in/commands/)

**[Watch the VS Code walkthrough (3:59)](https://kubedeck.in/media/kubedeck-tour.mp4)** — Install KubeDeck, open the offline sample cluster, and investigate a restarting pod using events and previous container logs.

## Get started

1. Open **Extensions** in VS Code, search for `@id:kubedeck.kubedeck` and select **Install**. For a local VSIX, use **… → Install from VSIX…** instead.
2. Open the KubeDeck icon in the Activity Bar or use the Command Palette with **KubeDeck: Explore Sample Cluster**. The sample needs no credentials or external tools.
3. To use a real cluster, install `kubectl` locally and reopen VS Code so it can find the executable. Install Helm for chart operations.
4. In a trusted window, run **KubeDeck: Add Local Kubeconfig**. Select one or more files. If a file can run a credential helper, review the file and the executable before checking it in the approval list. Press **Esc** to keep helpers blocked. To review a skipped file again, add it again.
5. Choose **Connect** beside one context or **Connect all** for the full selection. Your terminal's current context stays unchanged. The dashboard opens in the configured namespace when one is set.

## Private connections

Start any required network connection or local tunnel first. Select both the original kubeconfig and its matching tunnel file, then choose **Connect all**. If a direct check fails, KubeDeck can retry through a working HTTPS loopback endpoint when both approved configurations match on the helper name, arguments, environment and embedded certificate authority. This requires an explicit cluster ID and region. The original credentials remain in use. Look for **Verified tunnel** in the connection list.

If a connection still fails, check your sign-in, VPN and tunnel destination. Obtain a current configuration if the certificate is invalid. KubeDeck keeps TLS verification enabled.

## Try an investigation

Choose **Workloads → Pods**, filter for **ContainerCreating**, and select the **monitoring** namespace. Inspect the pending pod's **Events** and **YAML** to compare its CPU request with available capacity. Clear the namespace selection, choose **CrashLoopBackOff** and open **Logs → Previous** to inspect the last container run.

The dashboard also includes node logs, resource usage, deployment comparisons, topology, GPU planning, Helm, role checks, port forwards and a read-only kubectl console. Use **Preferences** for color themes, fonts and table density.

## Session controls

- **KubeDeck: Open Dashboard** opens the context list. **KubeDeck: Refresh** rescans selected files on that page or refreshes the current resource view.
- **KubeDeck: Search** opens dashboard search. **KubeDeck: Open kubectl Console** opens the read-only command panel.
- Sessions start read-only. **KubeDeck: Change Session Access** asks before enabling changes for the loaded contexts. Run it again to disable changes. The sample always stays read-only. Kubernetes authorization and resource confirmations still apply.
- Closing the tab clears selected paths, resets write access and stops managed forwards. Close any interactive SSH terminal separately.
- In Restricted Mode only the sample is available. Helper approvals made in VS Code apply to the reviewed file contents for the current tab. After a file changes, add it again to review the new version. Files explicitly trusted by path in `KUBEDECK_TRUSTED_CONFIGS` use that separate environment setting.
- No account, separate desktop app or local HTTP service is required. The extension keeps kubeconfigs on your machine. Live actions use your local tools and contact the endpoints and authentication services they specify. Review logs and exported files for sensitive data before sharing.

Licensed under Apache 2.0. Third-party license notices are included in the package.
