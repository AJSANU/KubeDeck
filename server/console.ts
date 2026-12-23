type Params = Record<string, any>
type Request = { action: string; params: Params }

function requireValid(value: unknown, message = 'Unsupported read-only command.'): asserts value {
  if (!value) throw new Error(message)
}

const switches = new Map([
  ['-n', 'namespace'],
  ['--namespace', 'namespace'],
  ['-A', 'allNamespaces'],
  ['--all-namespaces', 'allNamespaces'],
  ['-l', 'selector'],
  ['--selector', 'selector'],
  ['--field-selector', 'fieldSelector'],
  ['-o', 'output'],
  ['--output', 'output'],
  ['-c', 'container'],
  ['--container', 'container'],
  ['--tail', 'tail'],
  ['--since', 'since'],
  ['-p', 'previous'],
  ['--previous', 'previous'],
  ['--timestamps', 'timestamps'],
  ['--list', 'list'],
  ['--subresource', 'subresource'],
])
const toggles = new Set(['allNamespaces', 'timestamps', 'previous', 'list'])
const patterns: Record<string, RegExp> = {
  namespace: /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/,
  container: /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/,
  subresource: /^[a-z0-9][-a-z0-9]*$/,
  selector: /^[a-zA-Z0-9_!][a-zA-Z0-9_. /!=(),-]*$/,
  fieldSelector: /^[a-zA-Z0-9_][a-zA-Z0-9_.:/!=,-]*$/,
  output: /^(?:json|yaml|wide)$/,
  since: /^(?:\d{1,6}[hms]){1,3}$/,
  tail: /^[1-9]\d{0,3}$/,
}

// This is a command palette grammar, not a terminal shell. Only map known
// options to typed parameters; no user-provided argv ever reaches a process.
export function command(input: string, namespace: string): Request {
  requireValid(
    typeof input === 'string' && input.length <= 4096 && !/[\x00-\x1f\x7f;|&$<>\x60\\]/.test(input),
    'Enter one read-only command without shell operators.',
  )
  const tokens: string[] = []
  let token = '',
    quote = ''
  for (const ch of input.trim()) {
    if (quote) {
      if (quote === ch) quote = ''
      else token += ch
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === ' ') {
      if (token) tokens.push(token)
      token = ''
    } else token += ch
  }
  requireValid(!quote, 'Close the quoted argument.')
  if (token) tokens.push(token)
  if (tokens[0] === 'kubectl') tokens.shift()
  const args: string[] = [],
    options: Params = {}
  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i]
    if (!arg.startsWith('-')) {
      args.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const flag = switches.get(eq < 0 ? arg : arg.slice(0, eq))
    requireValid(flag && !(flag in options), 'Unknown or repeated option.')
    if (toggles.has(flag)) {
      requireValid(eq < 0, 'This switch takes no value.')
      options[flag] = true
    } else {
      const value = eq < 0 ? tokens[++i] : arg.slice(eq + 1)
      requireValid(value && patterns[flag].test(value), 'Invalid value for ' + flag + '.')
      if (flag === 'tail') requireValid(Number(value) <= 5000, 'Tail must be at most 5000.')
      options[flag] = flag === 'tail' ? Number(value) : value
    }
  }
  requireValid(!(options.namespace && options.allNamespaces), 'Choose a namespace or all namespaces.')
  const ns = options.allNamespaces ? '' : (options.namespace ?? namespace)
  requireValid(typeof ns === 'string' && (!ns || patterns.namespace.test(ns)), 'Invalid namespace.')
  function result(action: string, params: Params, allowed: string[] = []): Request {
    requireValid(
      Object.keys(options).every((k) => k === 'namespace' || allowed.includes(k)),
      'An option is unsupported for this command.',
    )
    const { list: _list, allNamespaces, ...rest } = options
    return {
      action,
      params: {
        ...rest,
        namespace: ns,
        ...params,
        ...(action === 'canI' && allNamespaces ? { allNamespaces } : {}),
      },
    }
  }
  function target(words: string[]) {
    const parts = words.length === 1 ? words[0].split('/') : words
    requireValid(parts.length === 1 || parts.length === 2, 'Specify a single resource and optional name.')
    const [resource, name] = parts
    requireValid(
      resource.length <= 253 &&
        /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/i.test(resource) &&
        !resource.includes('..') &&
        resource.toLowerCase() !== 'all',
      'Invalid resource type.',
    )
    if (parts.length === 2)
      requireValid(name.length <= 253 && /^[a-z0-9][a-z0-9.:_-]*$/i.test(name), 'Invalid object name.')
    return { resource: resource.toLowerCase(), ...(name ? { name } : {}) }
  }
  const op = args.shift()
  if (op === 'get' || op === 'describe') {
    const object = target(args)
    if (op === 'describe') {
      requireValid(object.name, 'Describe requires a resource name.')
      return result('describe', object)
    }
    return object.name
      ? result('get', object, ['output'])
      : result('list', object, ['allNamespaces', 'selector', 'fieldSelector', 'output'])
  }
  if (op === 'logs') {
    const object = target(args.length === 1 && !args[0].includes('/') ? ['pods', args[0]] : args)
    requireValid(object.name && /^(pods?|po)$/.test(object.resource), 'Specify one pod for logs.')
    return result('logs', { name: object.name, namespace: ns || 'default' }, [
      'container',
      'tail',
      'since',
      'previous',
      'timestamps',
    ])
  }
  if (op === 'top') {
    const object = target(args)
    requireValid(/^(pods?|po|nodes?|no)$/.test(object.resource), 'Choose pods or nodes.')
    return result('metrics', { ...object, resource: object.resource.startsWith('n') ? 'nodes' : 'pods' }, [
      'allNamespaces',
    ])
  }
  if (op === 'auth' && args.shift() === 'can-i') {
    if (options.list) {
      requireValid(!args.length)
      return result('permissions', {}, ['list'])
    }
    const verb = args.shift()
    requireValid(verb && /^[a-z]+$/.test(verb), 'Specify a verb and resource.')
    return result('canI', { verb, ...target(args) }, ['allNamespaces', 'subresource'])
  }
  if (op === 'rollout' && args.shift() === 'history') {
    const object = target(args)
    requireValid(object.name, 'Specify a workload name.')
    return result('rolloutHistory', { ...object, namespace: ns || 'default' })
  }
  throw new Error('Use get, describe, logs, top, auth can-i or rollout history.')
}
