import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ListFilter, Search } from 'lucide-react'
import './namespace.css'

type Props = {
  value: string
  names: string[]
  onChange: (value: string) => void
  loading: boolean
  limited: boolean
  allowAll: boolean
}

const label = (name: string) => name || 'All namespaces'
const valid = (name: string) =>
  typeof name === 'string' && /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(name)

export default function NamespacePicker({ value, names, onChange, loading, limited, allowAll }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const known = useMemo(() => [...new Set([...names, value].filter(valid))].sort(), [names, value])
  const term = query.trim().toLowerCase()
  const manual = limited || (!loading && !names.length)
  const custom = manual && valid(term) && !known.includes(term)
  const choices = useMemo(() => {
    const matches = known.filter((name) => name.includes(term))
    if (allowAll && (!term || (term.startsWith('all') && label('').toLowerCase().startsWith(term))))
      matches.unshift('')
    if (custom) matches.push(term)
    return matches
  }, [known, term, allowAll, custom])
  const preferred = !term ? value : known.includes(term) ? term : choices[0]
  const index = Math.max(0, choices.indexOf(cursor ?? preferred))
  const current = choices[index]
  const title = value || (allowAll ? label('') : 'Choose namespace')

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function choose(name: string) {
    close()
    if (name !== value) onChange(name)
  }

  useLayoutEffect(() => {
    if (!open) return
    const anchor = root.current!
    const panel = menu.current!
    const main = anchor.closest('main')!
    // The toolbar can wrap. Keep the menu over the workspace, clear of the command panel.
    const align = () => {
      const box = anchor.getBoundingClientRect()
      const bounds = main.getBoundingClientRect()
      const left = Math.max(
        bounds.left + 8,
        Math.min(box.right, bounds.left + main.clientWidth - 8) - panel.offsetWidth,
      )
      panel.style.left = left - box.left + 'px'
    }
    const observer = new ResizeObserver(align)
    observer.observe(main)
    observer.observe(anchor)
    align()
    input.current?.focus({ preventScroll: true })
    return () => observer.disconnect()
  }, [open])

  useLayoutEffect(() => {
    if (!open || current === undefined) return
    const item = list.current?.children[index] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [open, index, current])

  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  return (
    <div
      className="ns-picker"
      ref={root}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={'kd-btn ns-trigger' + (value ? ' filtered' : '')}
        title={'Filter by namespace · ' + title}
        aria-label="Filter by namespace"
        aria-expanded={open}
        aria-describedby={id + '-current'}
        aria-controls={open ? id : undefined}
        aria-haspopup="listbox"
        onClick={() => {
          setQuery('')
          setCursor(undefined)
          setOpen(!open)
        }}
      >
        <ListFilter aria-hidden="true" />
        <span id={id + '-current'}>{title}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div className="ns-menu" ref={menu}>
          <div className="ns-search">
            <Search size={15} aria-hidden="true" />
            <input
              ref={input}
              value={query}
              role="combobox"
              aria-label="Search namespaces"
              placeholder="Search namespaces…"
              autoComplete="off"
              spellCheck={false}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={id}
              aria-activedescendant={current !== undefined ? id + '-' + index : undefined}
              onChange={(e) => {
                setQuery(e.target.value)
                setCursor(undefined)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && current !== undefined) {
                  e.preventDefault()
                  choose(current)
                } else if (choices.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault()
                  const delta = e.key === 'ArrowDown' ? 1 : -1
                  setCursor(choices[(index + delta + choices.length) % choices.length])
                }
              }}
            />
          </div>
          <div id={id} role="listbox" aria-label="Namespaces" className="ns-list" ref={list}>
            {choices.map((name, i) => (
              <div
                key={name}
                id={id + '-' + i}
                role="option"
                aria-selected={name === value}
                className={index === i ? 'highlighted' : ''}
                title={label(name)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(name)}
              >
                <span>{custom && name === term ? 'Use ' + name : label(name)}</span>
                {name === value && <Check size={15} aria-hidden="true" />}
              </div>
            ))}
          </div>
          {(loading || manual || !choices.length) && (
            <div className="ns-tip" role="status">
              {loading
                ? 'Loading namespaces…'
                : !choices.length && manual && term
                  ? 'Use up to 63 lowercase letters, numbers or internal hyphens.'
                  : manual
                    ? 'Enter a namespace by name if it isn’t listed.'
                    : 'No matching namespaces.'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
