import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const maxMappingSize = 256 * 1024
const mappingError =
  'Check the local node SSH mapping. Use a user-owned JSON file without group or public write access.'

function aliasName(value: unknown) {
  // Never accept a username, port, query, shell flag, escape or command in an SSH URL.
  if (
    typeof value !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value) ||
    /[\r\n]/.test(value) ||
    value.includes('..')
  )
    throw new Error('Invalid SSH alias in the local node mapping.')
  return value
}

function entry(object: unknown, key: string) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(mappingError)
  return Object.hasOwn(object, key) ? (object as Record<string, unknown>)[key] : undefined
}

// Neither mapping paths nor SSH targets come from the browser or from node annotations.
export async function nodeAlias(
  id: string,
  node: string,
  path = process.env.KUBEDECK_NODE_SSH ?? join(homedir(), '.kubedeck', 'nodes.json'),
) {
  if (!isAbsolute(path)) throw new Error('KUBEDECK_NODE_SSH must be an absolute file path.')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    (e) => {
      if (e.code === 'ENOENT') return
      throw new Error(mappingError)
    },
  )
  if (!handle) return
  let config: unknown
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxMappingSize || stat.uid !== process.getuid?.() || stat.mode & 0o022)
      throw new Error(mappingError)
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(data, 0, stat.size, 0)
    if (bytesRead !== stat.size) throw new Error(mappingError)
    config = JSON.parse(data.toString('utf8'))
  } catch {
    throw new Error(mappingError)
  } finally {
    await handle.close()
  }
  const nodes = entry(config, id)
  if (nodes === undefined) return
  const value = entry(nodes, node)
  if (value !== undefined) return aliasName(value)
}

async function openMacTerminal(alias: string) {
  if (process.platform !== 'darwin') throw new Error('Open the configured SSH alias in your local terminal.')
  const url = 'ssh://' + aliasName(alias)
  // Delegate host authentication and known-host handling to the user’s local SSH profile.
  try {
    await promisify(execFile)('/usr/bin/open', ['-b', 'com.apple.Terminal', url], {
      timeout: 8000,
      shell: false,
      maxBuffer: 32768,
    })
  } catch {
    throw new Error('Terminal could not open. Copy the SSH command and run it locally.')
  }
}

export const nodeTerminal = {
  aliasFor: nodeAlias,
  supported: process.env.KUBEDECK_EDITOR !== 'true' && process.platform === 'darwin',
  open:
    process.env.KUBEDECK_EDITOR === 'true'
      ? async (_alias: string) => {
          throw new Error('No editor terminal is available.')
        }
      : openMacTerminal,
}
