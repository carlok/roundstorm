import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aboutText, type DaemonAbout } from './about.ts'

const about: DaemonAbout = {
  version: '0.3.0', node: 'v22.16.0', platform: 'win32 x64',
  rows: [
    { label: 'Data folder', value: 'C:\\rs', env: ['ROUNDSTORM_DATA'], source: 'default' },
    { label: 'Storage', value: 'node:sqlite · SQLite 3.50.0', env: [], source: null },
    { label: 'Turn deadline', value: '6 min', env: ['ROUNDSTORM_TURN_TIMEOUT_MS'], source: 'ignored' },
  ],
}

test('the copied text is one aligned line per setting, with where each came from', () => {
  assert.equal(aboutText(about), [
    'Roundstorm 0.3.0 · Node v22.16.0 · win32 x64',
    'Data folder    C:\\rs  (default, ROUNDSTORM_DATA)',
    'Storage        node:sqlite · SQLite 3.50.0',
    'Turn deadline  6 min  (ignored: invalid value, ROUNDSTORM_TURN_TIMEOUT_MS)',
  ].join('\n'))
})
