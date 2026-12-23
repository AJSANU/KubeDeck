import { useEffect, useLayoutEffect, useState } from 'react'
import { Check, Minus, Monitor, Moon, Plus, RotateCcw, Sun } from 'lucide-react'
import { save, stored } from './api'
import './appearance.css'

const themes = [
  { id: 'lagoon', name: 'Lagoon', dark: false },
  { id: 'ocean', name: 'Ocean', dark: false },
  { id: 'sand', name: 'Sand', dark: false },
  { id: 'midnight', name: 'Midnight', dark: true },
  { id: 'plum', name: 'Plum', dark: true },
  { id: 'contrast', name: 'High contrast', dark: true },
] as const
type Theme = (typeof themes)[number]['id']
type Settings = {
  light: Theme
  dark: Theme
  mode: 'light' | 'dark' | 'system'
  font: 'inter' | 'system' | 'rounded'
  size: number
  code: number
  compact: boolean
  reduced: boolean
}
const defaults: Settings = {
  mode: 'dark',
  light: 'lagoon',
  dark: 'plum',
  font: 'inter',
  size: 13,
  code: 12,
  compact: false,
  reduced: false,
}
function readSettings(): Settings {
  const data = stored<Partial<Settings> | null>('appearance', null)
  if (!data) {
    const legacy = stored<boolean | null>('dark', null)
    return {
      ...defaults,
      mode: legacy === false ? 'light' : defaults.mode,
      dark: legacy === true ? 'midnight' : defaults.dark,
      compact: !!stored('dense', false),
    }
  }
  const valid = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
  return {
    light: themes.find((t) => t.id === data.light && !t.dark)?.id ?? defaults.light,
    dark: themes.find((t) => t.id === data.dark && t.dark)?.id ?? defaults.dark,
    mode: data.mode === 'system' || data.mode === 'light' || data.mode === 'dark' ? data.mode : defaults.mode,
    font: data.font === 'system' || data.font === 'rounded' ? data.font : 'inter',
    size: valid(data.size, 11, 17) ? data.size! : defaults.size,
    code: valid(data.code, 10, 20) ? data.code! : defaults.code,
    compact: data.compact === true,
    reduced: data.reduced === true,
  }
}

export function useAppearance() {
  const [value, set] = useState(readSettings)
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(query.matches)
    query.addEventListener('change', update)
    update()
    return () => query.removeEventListener('change', update)
  }, [])
  const dark = value.mode === 'system' ? systemDark : value.mode === 'dark'
  const theme = dark ? value.dark : value.light
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.palette = theme
    root.dataset.font = value.font
    root.dataset.motion = value.reduced ? 'reduced' : 'normal'
    root.style.setProperty('--type-scale', String(value.size / 13))
    root.style.setProperty('--code-size', value.code + 'px')
    save('appearance', value)
  }, [value, dark, theme])
  const patch = (part: Partial<Settings>) => set((old) => ({ ...old, ...part }))
  const toggle = () => patch({ mode: dark ? 'light' : 'dark' })
  return { value, patch, dark, theme, toggle, reset: () => set({ ...defaults }) }
}

function SizeControl({
  label,
  value,
  min,
  max,
  change,
}: {
  label: string
  value: number
  min: number
  max: number
  change: (n: number) => void
}) {
  return (
    <div className="ap-size">
      <button aria-label={'Decrease ' + label} disabled={value === min} onClick={() => change(value - 1)}>
        <Minus size={14} />
      </button>
      <input
        aria-label={label}
        aria-valuetext={value + ' pixels'}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => change(Number(e.target.value))}
      />
      <button aria-label={'Increase ' + label} disabled={value === max} onClick={() => change(value + 1)}>
        <Plus size={14} />
      </button>
      <output>{value} px</output>
    </div>
  )
}

export function Switch({ title, active, change }: { title: string; active: boolean; change: () => void }) {
  return (
    <button className="ap-switch" role="switch" aria-label={title} aria-checked={active} onClick={change}>
      <i />
    </button>
  )
}

export function Appearance({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  const { value, patch, dark, theme } = appearance
  const follow = value.mode === 'system'
  return (
    <div className="ap-design">
      <div className="ap-line ap-heading">
        <h3>Color theme</h3>
        <div className="ap-follow">
          <Monitor size={14} /> Follow system
          <Switch
            title="Follow system"
            active={follow}
            change={() => patch({ mode: follow ? (dark ? 'dark' : 'light') : 'system' })}
          />
        </div>
      </div>
      <div className="ap-themes" role="group" aria-label="Color theme">
        {themes.map((t) => {
          const active = theme === t.id
          return (
            <button
              key={t.id}
              aria-label={t.name}
              aria-pressed={active}
              onClick={() => {
                const mode = t.dark ? 'dark' : 'light'
                patch({ [mode]: t.id, mode: follow && t.dark === dark ? 'system' : mode })
              }}
            >
              <div className="ap-swatch" data-palette={t.id} aria-hidden>
                <div className="ap-side">
                  <i />
                  <i />
                  <i />
                </div>
                <div className="ap-canvas">
                  <b />
                  <span />
                  <span />
                  <div>
                    {[45, 70, 42, 86, 63, 92, 48, 75, 58].map((h, i) => (
                      <i key={i} style={{ height: h + '%' }} />
                    ))}
                  </div>
                </div>
              </div>
              <div className="ap-caption">
                {t.dark ? <Moon size={13} /> : <Sun size={13} />} {t.name} {active && <Check size={15} />}
              </div>
            </button>
          )
        })}
      </div>
      <div className="ap-line">
        <label htmlFor="ap-font">Interface font</label>
        <select
          id="ap-font"
          value={value.font}
          onChange={(e) => patch({ font: e.target.value as Settings['font'] })}
        >
          <option value="inter">Inter</option>
          <option value="system">System default</option>
          <option value="rounded">Rounded</option>
        </select>
      </div>
      <div className="ap-line">
        <span>Font size</span>
        <SizeControl
          label="Font size"
          value={value.size}
          min={11}
          max={17}
          change={(size) => patch({ size })}
        />
      </div>
      <div className="ap-line">
        <span>Logs &amp; code</span>
        <SizeControl
          label="Logs and code font size"
          value={value.code}
          min={10}
          max={20}
          change={(code) => patch({ code })}
        />
      </div>
      <div className="ap-preview">
        <span>
          <i /> All replicas ready
        </span>
        <code>kubectl get pods</code>
      </div>
      <div className="ap-line">
        <span>Compact tables</span>
        <Switch
          title="Compact tables"
          active={value.compact}
          change={() => patch({ compact: !value.compact })}
        />
      </div>
      <div className="ap-line">
        <span>Reduce motion</span>
        <Switch
          title="Reduce motion"
          active={value.reduced}
          change={() => patch({ reduced: !value.reduced })}
        />
      </div>
      <button className="ap-reset" onClick={appearance.reset}>
        <RotateCcw size={13} />
        Reset appearance
      </button>
    </div>
  )
}
