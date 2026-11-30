import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openCodeNativeRunner } from '@mako/host/harnesses/opencode/native-runner'
import { OPENCODE_VERSIONS } from '@mako/host/harnesses/opencode/versions'
import { NativeStores } from '@mako/sessions/read-only-sqlite'

const runner = openCodeNativeRunner(new NativeStores(false))
const tooOld = new RegExp(`Mako runs OpenCode ${OPENCODE_VERSIONS.oldest.replaceAll('.', '\\.')} or newer`)

// Exercises the built adapter, including its real database worker and version subprocess.
const root = await mkdtemp(join(tmpdir(), 'mako-native-runtime-'))
try {
  const binary = join(root, 'renamed-agent')
  await writeFile(binary, '#!/bin/sh\nprintf "opencode v2.0.27\\n"\n')
  await chmod(binary, 0o700)
  const current = join(root, 'custom.db')
  const legacy = join(root, 'legacy.db')
  for (const [path, v2] of [[current, true], [legacy, false]]) {
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE session (id TEXT PRIMARY KEY); INSERT INTO session VALUES (\'ses_fixture\');')
      if (v2) db.exec('CREATE TABLE session_message (id TEXT, session_id TEXT, data TEXT)')
      else db.exec('CREATE TABLE message (id TEXT, session_id TEXT, data TEXT); CREATE TABLE part (id TEXT, session_id TEXT, data TEXT)')
    } finally { db.close() }
  }
  const env = { ...process.env, OPENCODE_BIN_PATH: binary, OPENCODE_DB: current }
  const settings = { model: 'provider/model', options: { effort: 'high' } }
  const fresh = await runner.fresh('hello', settings, env)
  assert.equal(fresh.command, binary)
  assert.deepEqual(fresh.args, ['run', '--auto', '--model', 'provider/model#high'])
  assert.deepEqual(fresh.prompt, { text: 'hello' }, 'the message goes over standard input, never the command line')
  const resumed = await runner.resume('ses_fixture', 'next', { ...settings, nativePath: `${current}#ses_fixture` }, env)
  assert.deepEqual(resumed.args, ['run', '--auto', '--session', 'ses_fixture', '--model', 'provider/model#high'])
  assert.deepEqual(resumed.prompt, { text: 'next' })
  await assert.rejects(runner.resume('ses_fixture', 'next', { nativePath: `${legacy}#ses_fixture` }, env), /different native store/)
  await assert.rejects(runner.resume('ses_fixture', 'next', { nativePath: `${legacy}#ses_fixture` }, { ...env, OPENCODE_DB: legacy }), /v1 sessions are no longer supported/)
  await writeFile(binary, '#!/bin/sh\nprintf "1.4.11\\n"\n')
  await assert.rejects(runner.fresh('hello', settings, env), tooOld)
  await assert.rejects(runner.resume('ses_fixture', 'next', { nativePath: `${current}#ses_fixture` }, env), tooOld)
  await assert.rejects(runner.resume('ses_missing', 'next', { nativePath: `${current}#ses_missing` }, env), /missing from its native database/)
  console.log('Built OpenCode headless adapter: v2-only native store resolution, account environment, renamed binary, v2 arguments and v1 refusal, missing/mismatched source refusal')
} finally { await rm(root, { recursive: true, force: true }) }
