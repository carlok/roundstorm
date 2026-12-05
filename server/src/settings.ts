/**
 * What this daemon is actually running with (#102).
 *
 * Data folder, address, token mode, turn deadline, history budget and embedder
 * were visible only in the startup log or the README, and the log is the one
 * thing a desktop-app user never sees. This gathers the effective values, says
 * which environment variable changes each, and whether it was set, left at its
 * default, or set to something the daemon ignored. Read-only: changing them stays
 * an environment matter, so a page that can reach the API cannot reconfigure the
 * daemon.
 *
 * The token itself is never reported, only whether one is required.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

type Env = Record<string, string | undefined>

// ROUNDSTORM_PORT is the documented name; PORT stays accepted because the shell
// and older scripts set it.
export const listenPort = (env: Env = process.env): number => Number(env.ROUNDSTORM_PORT ?? env.PORT ?? 8787)

/** Loopback unless explicitly told otherwise; see index.ts for why. */
export const listenHost = (env: Env = process.env): string => env.ROUNDSTORM_HOST ?? '127.0.0.1'

export const isLoopbackHost = (host: string): boolean =>
  host === '127.0.0.1' || host === 'localhost' || host === '::1'

/**
 * Where saved files go: ROUNDSTORM_BACKUP_DIR, else Downloads. Never a caller-
 * supplied path, so a page that can reach the API cannot choose where to write.
 */
export const saveDir = (env: Env = process.env): string =>
  env.ROUNDSTORM_BACKUP_DIR?.trim() || join(homedir(), 'Downloads')

declare const __ROUNDSTORM_VERSION__: string | undefined

/** The bundle has the version baked in; from source it is read from package.json. */
export function daemonVersion(): string {
  if (typeof __ROUNDSTORM_VERSION__ === 'string') return __ROUNDSTORM_VERSION__
  try {
    return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version
  } catch {
    return 'unknown'
  }
}

export interface SettingFacts {
  version: string
  node: string
  platform: string
  dataPath: string
  storage: string
  host: string
  port: number
  tokenRequired: boolean
  turnTimeoutMs: number
  historyChars: number
  embedUrl: string
  embedModel: string
  /** Whether the embedder answered; semantic search is off without it. */
  embedReachable: boolean
  saveDir: string
}

/** set: from the environment. ignored: set, but not to a value the daemon accepts. */
export type SettingSource = 'default' | 'set' | 'ignored'

export interface SettingRow {
  label: string
  value: string
  /** The variables that change it; empty when nothing does. */
  env: string[]
  source: SettingSource | null
  note?: string
}

export interface DaemonAbout {
  version: string
  node: string
  platform: string
  rows: SettingRow[]
}

const given = (env: Env, ...names: string[]) => names.some(n => (env[n] ?? '').trim() !== '')

function duration(ms: number): string {
  if (ms % 60_000 === 0) return `${ms / 60_000} min`
  return `${Math.round(ms / 100) / 10} s`
}

export function describeSettings(f: SettingFacts, env: Env): DaemonAbout {
  const source = (...names: string[]): SettingSource => (given(env, ...names) ? 'set' : 'default')

  // A value the daemon rejected falls back to the default without a word at run
  // time; this is the one place that says so.
  const checked = (name: string, effective: number, parse: (n: number) => number): SettingSource => {
    if (!given(env, name)) return 'default'
    const n = Number(env[name])
    return Number.isFinite(n) && parse(n) === effective ? 'set' : 'ignored'
  }

  const loopback = isLoopbackHost(f.host)
  const rows: SettingRow[] = [
    { label: 'Data folder', value: f.dataPath, env: ['ROUNDSTORM_DATA'], source: source('ROUNDSTORM_DATA') },
    { label: 'Storage', value: f.storage, env: [], source: null },
    {
      label: 'Listening on', value: `http://${f.host}:${f.port}`,
      env: ['ROUNDSTORM_HOST', 'ROUNDSTORM_PORT'], source: source('ROUNDSTORM_HOST', 'ROUNDSTORM_PORT', 'PORT'),
      ...(loopback ? {} : { note: 'Reachable from other machines, not just this one.' }),
    },
    {
      label: 'Access token',
      value: f.tokenRequired ? 'Required for the API and the live connection' : 'Not required',
      env: ['ROUNDSTORM_TOKEN'], source: f.tokenRequired ? 'set' : 'default',
      ...(!f.tokenRequired && !loopback
        ? { note: 'Anyone who can reach this address can use the API, which can start processes here.' }
        : {}),
    },
    {
      label: 'Turn deadline', value: duration(f.turnTimeoutMs),
      env: ['ROUNDSTORM_TURN_TIMEOUT_MS'],
      source: checked('ROUNDSTORM_TURN_TIMEOUT_MS', f.turnTimeoutMs, n => n),
      note: 'How long one agent may take over one turn before it is cut off.',
    },
    {
      label: 'History budget', value: `${f.historyChars.toLocaleString('en-US')} characters`,
      env: ['ROUNDSTORM_HISTORY_CHARS'],
      source: checked('ROUNDSTORM_HISTORY_CHARS', f.historyChars, Math.floor),
      note: 'How much of the discussion each turn carries; older messages are reduced to one line each beyond it.',
    },
    {
      label: 'Embedder', value: `${f.embedModel} at ${f.embedUrl}`,
      env: ['ROUNDSTORM_EMBED_URL', 'ROUNDSTORM_EMBED_MODEL'],
      source: source('ROUNDSTORM_EMBED_URL', 'ROUNDSTORM_EMBED_MODEL'),
      note: f.embedReachable
        ? 'Reachable. Used for semantic search, to spot positions that say the same thing, and to pick the memory cards a turn recalls.'
        : 'Not reachable, so search is by keyword only, near-duplicate positions are not merged, and turns recall the newest memory cards.',
    },
    {
      label: 'Saved files', value: f.saveDir, env: ['ROUNDSTORM_BACKUP_DIR'], source: source('ROUNDSTORM_BACKUP_DIR'),
      note: 'Where backups and room exports are written.',
    },
  ]
  return { version: f.version, node: f.node, platform: f.platform, rows }
}
