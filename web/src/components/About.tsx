import { useEffect, useState } from 'react'
import { api } from '../lib/api.ts'
import { copyText } from '../lib/clipboard.ts'
import { aboutText, SOURCE_LABEL, type DaemonAbout } from '../lib/about.ts'

/**
 * Settings and about (#102): what the daemon is running with, read-only.
 *
 * In the desktop app the daemon's log is out of sight, so this is the one place
 * to see the data folder, the deadlines and whether the embedder is up, and to
 * copy all of it into a bug report. Changing any of it stays an environment
 * matter; the sheet says which variable does what.
 */
export function About({ onClose }: { onClose: () => void }) {
  const [about, setAbout] = useState<DaemonAbout | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<'Copied' | 'Could not copy' | null>(null)

  useEffect(() => {
    let live = true
    api('/api/about')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((a: DaemonAbout) => { if (live) setAbout(a) })
      .catch((e: Error) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [])

  const copy = async () => {
    if (!about) return
    setCopied(await copyText(aboutText(about)) ? 'Copied' : 'Could not copy')
    setTimeout(() => setCopied(null), 1500)
  }

  return (
    <div className="sheet-backdrop" onMouseDown={onClose}>
      <div className="manual about" role="dialog" aria-label="Settings and about" onMouseDown={e => e.stopPropagation()}>
        <div className="manual-head">
          <h2>Settings and about</h2>
          <span className="about-actions">
            <button className="linkish" onClick={copy} disabled={!about}>{copied ?? 'Copy for a bug report'}</button>
            <button className="linkish" onClick={onClose}>Close</button>
          </span>
        </div>
        <div className="manual-content">
          {error && <p className="manual-note">Could not ask the daemon: {error}</p>}
          {!about && !error && <p className="manual-aside">Asking the daemon…</p>}
          {about && (
            <>
              <p className="manual-lede">
                Roundstorm {about.version} · Node {about.node} · {about.platform}
              </p>
              <dl className="about-list">
                {about.rows.map(r => (
                  <div key={r.label} className="about-row">
                    <dt>{r.label}</dt>
                    <dd>
                      <code className="about-value">{r.value}</code>
                      {r.note && <span className="about-note">{r.note}</span>}
                      {r.env.length > 0 && (
                        <span className="about-env">
                          {r.source && <span className={`about-source ${r.source}`}>{SOURCE_LABEL[r.source]}</span>}
                          {r.env.map(v => <code key={v}>{v}</code>)}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="manual-aside">
                Read-only. To change a value, set its variable where the daemon starts and restart it. The README
                lists them all.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
