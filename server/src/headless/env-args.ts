/**
 * The two options that must be in place BEFORE the store and the scheduler load.
 *
 * `db.ts` resolves `ROUNDSTORM_DATA` at module load and creates the database there, and
 * `scheduler.ts` resolves `TURN_TIMEOUT_MS` the same way — both are constants, not reads
 * per call. Parsing argv inside `main()` would therefore be too late: the store would
 * already be open on the wrong directory and the deadline already fixed. This module is
 * imported first by `cli.ts` for exactly that reason, and it is the only place that
 * mutates the environment from arguments.
 */
import { resolve } from 'node:path'

const argv = process.argv.slice(2)

/** The value of `--flag <value>`, or undefined when the flag is absent or last. */
export function argValue(flag: string, args: string[] = argv): string | undefined {
  const i = args.indexOf(flag)
  return i !== -1 && i + 1 < args.length ? args[i + 1] : undefined
}

const data = argValue('--data')
if (data) process.env.ROUNDSTORM_DATA = resolve(data)

// Validated by parseTurnTimeout when the scheduler loads: anything that is not a whole
// number of at least 1000 ms falls back to the default rather than being forced through.
const turnTimeout = argValue('--turn-timeout')
if (turnTimeout) process.env.ROUNDSTORM_TURN_TIMEOUT_MS = turnTimeout
