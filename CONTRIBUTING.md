# Contributing to KubeDeck

Bug reports, documentation fixes, tests and code changes are welcome. You can run the app and its tests without a live Kubernetes cluster.

## Report a problem or suggest a feature

Search [existing issues](https://github.com/AJSANU/KubeDeck/issues) first. If you open a new issue, describe what you were trying to do, what happened and what you expected. Include the KubeDeck version, operating system and steps to reproduce with the sample cluster. For a feature, describe the workflow it would improve.

**Keep private data out of GitHub.** Use fictional names and sample data in issues, code, tests, screenshots and pull requests. Keep kubeconfigs, credentials, real logs, internal addresses and local connection files outside the checkout. Review screenshots for paths, context names and terminal output before sharing.

## Make a change

For a small documentation fix, edit the file on GitHub, preview the Markdown and propose the change in a pull request. You can skip the local build.

For code changes, use macOS or Linux with Git, Node.js 20.19 or later and npm. Install `kubectl` to run the offline HTTP integration test. Chrome is needed for browser tests.

1. [Fork KubeDeck](https://github.com/AJSANU/KubeDeck/fork). Replace `YOUR-USERNAME` below with your GitHub username. Use a short branch name that describes your change.

   ```sh
   git clone https://github.com/YOUR-USERNAME/KubeDeck.git
   cd KubeDeck
   git remote add upstream https://github.com/AJSANU/KubeDeck.git
   git fetch upstream
   git switch --no-track -c fix/namespace-filter upstream/main
   npm ci
   npm run build
   ```

2. Find the code you want to change. The React UI and sample data live in [src](src), the local API and command handlers in [server](server), and the native macOS window in [desktop/mac](desktop/mac). Look in [tests](tests) and alongside the server code for relevant tests.

3. Start the built app in a temporary home directory. This keeps your usual cluster settings out of the demo.

   ```sh
   env -i PATH="$PATH" HOME="$(mktemp -d)" \
     node dist/server.mjs connect --no-probe --no-open --port 47834
   ```

   Open [KubeDeck on localhost](http://127.0.0.1:47834) and choose **Explore sample cluster**. To try a code change, stop the server with **Ctrl+C**, run `npm run build` and start it again.

## Check your work

Add or update a test for the behavior you changed. From the project root, run the checks in order so the HTTP test can use the latest build.

```sh
npm run check
npm run build
npm test
npm run privacy
```

For UI changes, start the server above with the latest build. In a second terminal at the project root, run the Chrome tests with a synthetic cluster list. The screenshots go into a temporary folder.

```sh
KD_URL=http://127.0.0.1:47834 KD_OUT="$(mktemp -d)" npm run test:browser
```

## Push your branch and open a pull request

Stage only the files you changed. Replace the example path with your files, including any tests.

```sh
git status --short
git add -- src/NamespacePicker.tsx
git diff --cached --check
git diff --cached
```

Check the diff for private details and unrelated edits. The privacy scan catches common filenames and credential patterns, but it cannot detect everything. Once the diff looks right, commit and push to your fork.

```sh
git commit -m "Keep the selected namespace when filtering pods"
git push -u origin HEAD
```

On GitHub, choose **Compare & pull request**. Set the base to `AJSANU/KubeDeck` on `main` and compare it with your fork’s branch.

- Explain the problem and what changed. Link the issue if there is one.
- Give reviewers steps to verify the change. List checks you ran and any you skipped.
- For UI changes, include a screenshot with sample data only.

Push follow-up commits to the same branch to update the pull request. KubeDeck uses the [Apache License 2.0](LICENSE).
