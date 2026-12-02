import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeSettings, listenHost, listenPort, saveDir, type SettingFacts } from './settings.ts'

const facts: SettingFacts = {
  version: '9.9.9', node: 'v22.16.0', platform: 'win32 x64',
  dataPath: 'C:\\Users\\a\\AppData\\Roaming\\Roundstorm', storage: 'node:sqlite · SQLite 3.50.0',
  host: '127.0.0.1', port: 8787, tokenRequired: false,
  turnTimeoutMs: 360_000, historyChars: 60_000,
  embedUrl: 'http://127.0.0.1:1234/v1', embedModel: 'nomic', embedReachable: false,
  saveDir: 'C:\\Users\\a\\Downloads',
}
const row = (about: ReturnType<typeof describeSettings>, label: string) => {
  const r = about.rows.find(x => x.label === label)
  assert.ok(r, `no row "${label}"`)
  return r
}

test('with nothing set, every value reads as the default and names the variable that changes it', () => {
  const a = describeSettings(facts, {})
  assert.equal(a.version, '9.9.9')
  assert.deepEqual(a.rows.map(r => r.label), [
    'Data folder', 'Storage', 'Listening on', 'Access token', 'Turn deadline', 'History budget', 'Embedder', 'Saved files',
  ])
  for (const r of a.rows) assert.equal(r.source, r.env.length ? 'default' : null, r.label)
  assert.equal(row(a, 'Turn deadline').value, '6 min')
  assert.equal(row(a, 'History budget').value, '60,000 characters')
  assert.equal(row(a, 'Listening on').value, 'http://127.0.0.1:8787')
  assert.deepEqual(row(a, 'Turn deadline').env, ['ROUNDSTORM_TURN_TIMEOUT_MS'])
  assert.match(row(a, 'Embedder').note ?? '', /Not reachable/)
})

test('a variable the daemon accepted reads as set; one it fell back from reads as ignored', () => {
  const a = describeSettings({ ...facts, turnTimeoutMs: 90_000, historyChars: 20_000 },
    { ROUNDSTORM_TURN_TIMEOUT_MS: '90000', ROUNDSTORM_HISTORY_CHARS: '20000.7', ROUNDSTORM_DATA: 'D:\\rs' })
  assert.equal(row(a, 'Turn deadline').source, 'set')
  assert.equal(row(a, 'Turn deadline').value, '90 s')
  assert.equal(row(a, 'History budget').source, 'set')
  assert.equal(row(a, 'Data folder').source, 'set')

  // A bad value leaves the default in force, silently at run time; here it shows.
  const b = describeSettings(facts, { ROUNDSTORM_TURN_TIMEOUT_MS: '30', ROUNDSTORM_HISTORY_CHARS: 'lots' })
  assert.equal(row(b, 'Turn deadline').source, 'ignored')
  assert.equal(row(b, 'History budget').source, 'ignored')
  // Blank is the same as unset.
  assert.equal(row(describeSettings(facts, { ROUNDSTORM_DATA: '  ' }), 'Data folder').source, 'default')
})

test('the token is never reported, only whether one is required', () => {
  const secret = 'tok-3f9a1c'
  const a = describeSettings({ ...facts, tokenRequired: true }, { ROUNDSTORM_TOKEN: secret })
  assert.equal(JSON.stringify(a).includes(secret), false)
  assert.match(row(a, 'Access token').value, /^Required/)
  assert.equal(row(a, 'Access token').source, 'set')
})

test('binding beyond loopback is called out, and more loudly without a token', () => {
  const open = describeSettings({ ...facts, host: '0.0.0.0' }, { ROUNDSTORM_HOST: '0.0.0.0' })
  assert.match(row(open, 'Listening on').note ?? '', /other machines/)
  assert.match(row(open, 'Access token').note ?? '', /Anyone who can reach/)
  const guarded = describeSettings({ ...facts, host: '0.0.0.0', tokenRequired: true }, { ROUNDSTORM_HOST: '0.0.0.0' })
  assert.equal(row(guarded, 'Access token').note, undefined)
  assert.equal(row(describeSettings(facts, {}), 'Listening on').note, undefined)
})

test('the listen address and save folder follow the documented variables', () => {
  assert.equal(listenPort({}), 8787)
  assert.equal(listenPort({ PORT: '9000' }), 9000)
  assert.equal(listenPort({ ROUNDSTORM_PORT: '9100', PORT: '9000' }), 9100)
  assert.equal(listenHost({}), '127.0.0.1')
  assert.equal(listenHost({ ROUNDSTORM_HOST: '0.0.0.0' }), '0.0.0.0')
  assert.equal(saveDir({ ROUNDSTORM_BACKUP_DIR: ' /x/y ' }), '/x/y')
  assert.match(saveDir({}), /Downloads$/)
})
