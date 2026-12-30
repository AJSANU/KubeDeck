// Generate notices only from bundled components. Never copy the checkout, npm config or user paths.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [output, nodeLicense] = process.argv.slice(2)
if (!output || !nodeLicense || process.argv.length !== 4) {
  throw new Error('Usage: node scripts/notices.mjs <output.txt> <node-license-file|--vscode>')
}
const root = dirname(dirname(fileURLToPath(import.meta.url)))
function read(path) {
  const text = readFileSync(path, 'utf8').trimEnd()
  if (!text.trim() || text.includes('\0')) throw new Error('Missing or invalid license text.')
  return text
}

// VS Code provides its own extension host. The VSIX does not redistribute Node.js.
const runtime = nodeLicense === '--vscode' ? undefined : read(nodeLicense)
if (
  runtime &&
  (!/Node\.js is licensed for use/i.test(runtime) || !runtime.includes('Permission is hereby granted'))
) {
  throw new Error('Provide the complete LICENSE from the bundled Node.js distribution.')
}

const sections = ['KubeDeck third-party notices']
function add(title, text) {
  sections.push(title + '\n' + '='.repeat(title.length) + '\n\n' + text)
}

// Runtime JS, font, generated CSS, and the small preload and interop helpers emitted by the bundlers.
for (const name of [
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  'yaml',
  '@fontsource-variable/inter',
  'daisyui',
  'tailwindcss',
  'vite',
  'esbuild',
]) {
  const dir = join(root, 'node_modules', name)
  const pkg = JSON.parse(read(join(dir, 'package.json')))
  if (pkg.name !== name || !pkg.version) throw new Error('Invalid package metadata for ' + name)
  const file = ['vite', 'esbuild'].includes(name) ? 'LICENSE.md' : 'LICENSE'
  let license = read(join(dir, file))
  if (name === '@fontsource-variable/inter') {
    const documented = read(join(root, 'docs', 'Inter-LICENSE.txt'))
    if (license !== documented) throw new Error('Update docs/Inter-LICENSE.txt for the bundled font.')
    license = documented
  }
  // Only Vite's own runtime helper is emitted, not its development toolchain.
  if (name === 'vite') license = license.split('\n# Licenses of bundled dependencies')[0].trimEnd()
  add(name + ' ' + pkg.version, license)
  if (name === 'lucide-react') {
    // Lucide's ISC notice attributes the original Feather portions under MIT.
    const mit = read(join(root, 'node_modules/react/LICENSE'))
    const terms = mit.indexOf('Permission is hereby granted')
    if (terms < 0) throw new Error('Missing MIT license terms for Feather.')
    add(
      'Feather portions of Lucide',
      'MIT License\n\nCopyright (c) 2013-2022 Cole Bemis\n\n' + mit.slice(terms),
    )
  }
}
if (runtime) add('Node.js and its bundled dependencies', runtime)
writeFileSync(output, sections.join('\n\n\n') + '\n', 'utf8')
