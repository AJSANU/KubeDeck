import { ArrowRight, FolderOpen, FlaskConical, LockKeyhole } from 'lucide-react'

export default function EditorWelcome({
  add,
  sample,
  restricted,
}: {
  add: () => void
  sample: () => void
  restricted: boolean
}) {
  return (
    <div className="editor-welcome">
      <div className="ew-hero">
        <div>
          <span className="ew-label">KubeDeck for VS Code</span>
          <h1>Explore a cluster</h1>
          <p>
            {restricted
              ? 'This window is in Restricted Mode. Explore the offline sample, or use a trusted window for live contexts.'
              : 'Choose a local kubeconfig or try a sample cluster. Start in read-only mode and inspect pods, logs and events.'}
          </p>
          {!restricted && (
            <button className="kd-btn strong" onClick={add}>
              <FolderOpen size={16} />
              Add local kubeconfig
            </button>
          )}
        </div>
        <svg viewBox="0 0 234 171" aria-hidden="true">
          <path
            d="M117 31V63M38 95V76Q38 63 51 63H183Q196 63 196 76V95M117 63V95"
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
          />
          <rect x="52" y="1" width="130" height="35" rx="10" fill="var(--panel)" stroke="currentColor" />
          <circle cx="71" cy="18" r="5" fill="var(--good)" />
          <text x="85" y="23" fill="var(--text)" fontSize="13" fontWeight="600">
            Service
          </text>
          {[4, 83, 162].map((x, i) => (
            <g key={x} transform={'translate(' + x + ' 92)'}>
              <rect width="68" height="71" rx="11" fill="var(--panel)" stroke="var(--line)" />
              {[0, 1, 2, 3].map((n) => (
                <rect
                  key={n}
                  x={13 + 23 * (n % 2)}
                  y={14 + 23 * Math.floor(n / 2)}
                  rx="4"
                  width="18"
                  height="18"
                  fill={i === 2 && n === 3 ? 'var(--warn)' : 'var(--good)'}
                  opacity={n % 3 === 0 ? 1 : 0.74}
                />
              ))}
            </g>
          ))}
        </svg>
      </div>
      <section className="ew-sample">
        <FlaskConical size={23} />
        <div>
          <h2>Offline sample</h2>
          <p>
            126 pods across 18 nodes. Find a pending workload or investigate a restart loop without
            credentials.
          </p>
        </div>
        <button className="kd-btn" onClick={sample}>
          Explore sample cluster <ArrowRight size={15} />
        </button>
      </section>
      <div className="ew-note">
        <LockKeyhole size={15} />{' '}
        {restricted
          ? 'The sample uses only synthetic data.'
          : 'Only files you select are read. Closing this tab clears your selections.'}
      </div>
    </div>
  )
}
