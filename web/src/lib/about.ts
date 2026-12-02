/**
 * The daemon's effective settings (#102), as the about sheet shows them and as
 * plain text for a bug report. Pure, so it is tested without a browser.
 */
export interface SettingRow {
  label: string
  value: string
  env: string[]
  source: 'default' | 'set' | 'ignored' | null
  note?: string
}

export interface DaemonAbout {
  version: string
  node: string
  platform: string
  rows: SettingRow[]
}

export const SOURCE_LABEL: Record<NonNullable<SettingRow['source']>, string> = {
  default: 'default',
  set: 'set',
  ignored: 'ignored: invalid value',
}

/** What to paste into an issue: every value, where it came from, nothing secret. */
export function aboutText(a: DaemonAbout): string {
  const width = Math.max(...a.rows.map(r => r.label.length))
  const lines = [`Roundstorm ${a.version} · Node ${a.node} · ${a.platform}`]
  for (const r of a.rows) {
    const from = r.source && r.env.length ? `  (${SOURCE_LABEL[r.source]}, ${r.env.join(' / ')})` : ''
    lines.push(`${r.label.padEnd(width)}  ${r.value}${from}`)
  }
  return lines.join('\n')
}
