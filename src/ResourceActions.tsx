import { useId, useLayoutEffect, useRef, useState } from 'react'
import { inEditor } from './editor'
import { configPicker } from './desktop'
import { createPortal } from 'react-dom'
import {
  Activity,
  ArrowUpDown,
  Box,
  ChevronDown,
  CirclePause,
  CirclePlay,
  Clipboard,
  Ellipsis,
  FileCode2,
  FileText,
  History,
  ListMinus,
  LockKeyhole,
  Network,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  ShieldOff,
  Terminal,
  Trash2,
} from 'lucide-react'

type Obj = Record<string, any>
export type Tab =
  'Overview' | 'Events' | 'Logs' | 'Exec' | 'YAML' | 'Describe' | 'Rollout' | 'Node logs' | 'Connect' | 'Pods'
export type Action =
  | 'scale'
  | 'restart'
  | 'rollback'
  | 'delete'
  | 'cordon'
  | 'uncordon'
  | 'drain'
  | 'forward'
  | 'apply'
  | 'exec'
  | 'evict'
  | 'pauseRollout'
  | 'resumeRollout'
  | 'suspendSchedule'
  | 'resumeSchedule'
export type Choice = Tab | Action
export const scalable = ['deployments', 'statefulsets', 'replicasets', 'replicationcontrollers']
export const rollout = ['deployments', 'statefulsets', 'daemonsets']
const views: Record<Tab, [string, typeof Box]> = {
  Overview: ['View details', PanelRightOpen],
  Events: ['Events', Activity],
  Logs: ['View logs', ScrollText],
  'Node logs': ['Node logs', ScrollText],
  Connect: ['Connect to node', Terminal],
  Pods: ['Scheduled pods', Box],
  Exec: ['Run command', Terminal],
  YAML: ['View YAML', FileCode2],
  Describe: ['Describe', FileText],
  Rollout: ['Rollout history', History],
}
export const isTab = (choice: Choice): choice is Tab => Object.hasOwn(views, choice)
export const operations: Record<Action, [string, typeof Box]> = {
  scale: ['Scale replicas', ArrowUpDown],
  restart: ['Restart rollout', RefreshCw],
  rollback: ['Roll back', RotateCcw],
  pauseRollout: ['Pause rollout', Pause],
  resumeRollout: ['Resume rollout', Play],
  suspendSchedule: ['Suspend schedule', CirclePause],
  resumeSchedule: ['Resume schedule', CirclePlay],
  delete: ['Delete', Trash2],
  cordon: ['Cordon node', ShieldOff],
  uncordon: ['Uncordon node', ShieldCheck],
  drain: ['Drain node', ListMinus],
  forward: ['Forward port', Network],
  apply: ['Apply YAML', FileCode2],
  exec: ['Run command', Terminal],
  evict: ['Evict pod', ListMinus],
}
export const destructive = (id: Choice) => ['delete', 'evict', 'drain'].includes(id)
export function availableActions(kind: string, obj: Obj): Action[] {
  const actions: Action[] = []
  if (obj.metadata?.deletionTimestamp) return actions
  if (['pods', 'deployments', 'services'].includes(kind)) actions.push('forward')
  if (scalable.includes(kind)) actions.push('scale')
  if (rollout.includes(kind)) {
    if (kind === 'deployments') actions.push(obj.spec?.paused ? 'resumeRollout' : 'pauseRollout')
    if (!obj.spec?.paused) actions.push('restart', 'rollback')
  }
  if (kind === 'cronjobs') actions.push(obj.spec?.suspend ? 'resumeSchedule' : 'suspendSchedule')
  if (kind === 'nodes') actions.push(obj.spec?.unschedulable ? 'uncordon' : 'cordon', 'drain')
  if (kind === 'pods' && obj.metadata?.uid && !['Failed', 'Succeeded'].includes(obj.status?.phase))
    actions.push('evict')
  if (kind !== 'events') actions.push('delete')
  return actions
}

type Props = {
  obj: Obj
  kind: string
  readOnly: boolean
  sample: boolean
  disabled: boolean
  drawer?: boolean
  onSelect: (choice: Choice) => void
  onCopy: (text: string) => void
}

export default function ResourceActions({
  obj,
  kind,
  readOnly,
  sample,
  disabled,
  drawer,
  onSelect,
  onCopy,
}: Props) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const name = obj.metadata?.name || '',
    ns = obj.metadata?.namespace
  const inspect: Tab[] = ['Overview']
  if (kind === 'pods') inspect.push('Logs')
  if (kind === 'nodes') inspect.push('Connect', 'Node logs', 'Pods')
  if (kind !== 'events') inspect.push('Events')
  inspect.push('Describe', 'YAML')
  if (rollout.includes(kind)) inspect.push('Rollout')
  const manage: Choice[] = availableActions(kind, obj)
  if (kind === 'pods' && !obj.metadata?.deletionTimestamp) manage.unshift('Exec')
  const close = () => {
    setOpen(false)
    anchor.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!open) return
    const trigger = anchor.current!
    const box = menu.current!
    const rect = trigger.getBoundingClientRect()
    const below = innerHeight - rect.bottom - 12,
      above = rect.top - 12
    const up = below < box.offsetHeight && above > below
    box.style.maxHeight = Math.max(120, up ? above : below) + 'px'
    box.style.left = Math.max(8, Math.min(innerWidth - 8, rect.right) - box.offsetWidth) + 'px'
    box.style.top = Math.max(6, up ? rect.top - box.offsetHeight - 5 : rect.bottom + 5) + 'px'
    box.querySelector('button')?.focus({ preventScroll: true })
    const outside = (e: Event) => {
      if (!box.contains(e.target as Node) && !trigger.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function option(key: Choice) {
    const [label, Icon] = isTab(key) ? views[key] : operations[key]
    const locked = key === 'forward' ? sample : (key === 'Exec' || !isTab(key)) && readOnly
    return (
      <button
        key={key}
        role="menuitem"
        disabled={locked || disabled}
        className={destructive(key) ? 'rb-destructive' : ''}
        onClick={() => {
          close()
          onSelect(key)
        }}
      >
        <Icon size={15} />
        {label}
        {locked && <LockKeyhole className="rb-locked" aria-hidden size={12} />}
      </button>
    )
  }

  return (
    <>
      <button
        ref={anchor}
        className={drawer ? 'rb-drawer-trigger' : 'rb-row-trigger rb-icon'}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={drawer ? 'Actions' : 'Actions for ' + name}
        title={drawer ? 'Resource actions' : 'Actions for ' + name}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(!open)
        }}
      >
        {drawer ? (
          <>
            Actions <ChevronDown size={14} />
          </>
        ) : (
          <Ellipsis size={18} />
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={'Actions for ' + name}
            className="rb-root rb-popup"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Tab') {
                e.stopPropagation()
                if (e.key === 'Escape') e.preventDefault()
                close()
              } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                e.preventDefault()
                const items = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('button:enabled'))
                const i = items.indexOf(document.activeElement as HTMLButtonElement)
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? items.length - 1
                      : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
                items[next]?.focus()
              }
            }}
          >
            <div className="rb-menu-title">
              <strong title={name}>{name}</strong>
              {ns && <span>{ns}</span>}
            </div>
            {inspect.map(option)}
            <button
              role="menuitem"
              onClick={() => {
                close()
                onCopy(name)
              }}
            >
              <Clipboard size={15} />
              Copy name
            </button>
            {manage.length > 0 && (
              <>
                <div className="rb-menu-sep" />
                {manage.map(option)}
                {readOnly && (
                  <div className="rb-mode-note">
                    {sample ? (
                      'The sample is read-only.'
                    ) : (
                      <>
                        {inEditor ? (
                          'Use KubeDeck: Change Session Access in the Command Palette.'
                        ) : configPicker ? (
                          'In the macOS menu bar, choose Session → Enable Writes… → Restart With Writes.'
                        ) : (
                          <>
                            To enable locked actions, restart with <code>./kubedeck connect --write</code>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
