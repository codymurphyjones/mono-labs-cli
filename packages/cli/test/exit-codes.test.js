/**
 * Exit-code contract for @mono-labs/cli.
 *
 * Drives the real CLI against this repo's own `.mono/unit-test.json`, exactly the way a
 * consumer repo runs `yarn mono <command>`. The command runs a fake process in every phase
 * (preaction, background action, foreground action) and flags pick which one fails and how.
 *
 * The rule under test: mono's exit code is 0 only if every phase succeeded, and otherwise is
 * the failing child's exit code (or 1 for mono's own errors).
 *
 * Requires a built CLI (`yarn workspace @mono-labs/cli test` builds first).
 */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')

const REPO_ROOT = path.resolve(__dirname, '../../..')
const MONO_BIN = path.join(REPO_ROOT, 'packages/cli/bin/mono.js')
const isWin = process.platform === 'win32'

function runMono(args, { viaYarn = false } = {}) {
  const started = Date.now()
  const result = viaYarn
    ? spawnSync('yarn', ['--silent', 'mono', ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: isWin,
        timeout: 60_000,
      })
    : spawnSync(process.execPath, [MONO_BIN, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  return { code: result.status, signal: result.signal, output, ms: Date.now() - started }
}

const ran = (output, role, status) => output.includes(`[fake-process] role=${role} status=${status}`)

describe('mono unit-test: success', () => {
  test('exits 0 when every phase succeeds', () => {
    const r = runMono(['unit-test'])
    assert.equal(r.code, 0, r.output)
    assert.ok(ran(r.output, 'preaction', 'ok'), r.output)
    assert.ok(ran(r.output, 'action', 'ok'), r.output)
  })
})

describe('mono unit-test: foreground action failures', () => {
  test('--fail exits 1', () => {
    const r = runMono(['unit-test', '--fail'])
    assert.equal(r.code, 1, r.output)
    assert.ok(ran(r.output, 'action', 'fail'), r.output)
    assert.match(r.output, /fake action failed/)
  })

  test('propagates the exact exit code and error message', () => {
    const r = runMono(['unit-test', '--failAt', 'action', '--code', '3', '--message', 'deploy exploded'])
    assert.equal(r.code, 3, r.output)
    assert.match(r.output, /deploy exploded/)
    assert.match(r.output, /✖ mono: .*exited with code 3/)
  })

  test('an uncaught exception in the child exits non-zero', () => {
    const r = runMono(['unit-test', '--failAt', 'action', '--mode', 'throw', '--message', 'kaboom'])
    assert.equal(r.code, 1, r.output)
    assert.match(r.output, /kaboom/)
  })

  test('a child killed by a signal exits non-zero (128 + signal on POSIX)', () => {
    const r = runMono(['unit-test', '--failAt', 'action', '--mode', 'signal'])
    if (isWin) assert.notEqual(r.code, 0, r.output)
    else assert.equal(r.code, 143, r.output)
  })
})

describe('mono unit-test: preaction failures', () => {
  test('propagates the code and never starts the actions', () => {
    const r = runMono(['unit-test', '--failAt', 'preaction', '--code', '7'])
    assert.equal(r.code, 7, r.output)
    assert.ok(ran(r.output, 'preaction', 'fail'), r.output)
    assert.ok(!ran(r.output, 'action', 'start'), 'foreground action must not run after a failed preaction')
  })
})

describe('mono unit-test: background action failures', () => {
  test('fails the command and stops the foreground instead of waiting for it', () => {
    const r = runMono(['unit-test', '--failAt', 'background', '--code', '5', '--duration', '8000'])
    assert.equal(r.code, 5, r.output)
    assert.match(r.output, /Background action failed/)
    assert.ok(!ran(r.output, 'action', 'ok'), 'foreground should have been stopped')
    assert.ok(r.ms < 8000, `took ${r.ms}ms; mono waited for the foreground instead of failing fast`)
  })
})

describe('mono unit-test: mono-level errors', () => {
  test('an invalid option value exits 1 without running anything', () => {
    const r = runMono(['unit-test', '--failAt', 'bogus'])
    assert.equal(r.code, 1, r.output)
    assert.match(r.output, /Invalid value for --failAt: bogus/)
    assert.ok(!ran(r.output, 'preaction', 'start'), r.output)
  })
})

describe('yarn mono unit-test (end to end through yarn)', () => {
  test('success exits 0', () => {
    const r = runMono(['unit-test'], { viaYarn: true })
    assert.equal(r.code, 0, r.output)
  })

  test('failure exit code survives the yarn layer', () => {
    const r = runMono(['unit-test', '--failAt', 'action', '--code', '4'], { viaYarn: true })
    assert.equal(r.code, 4, r.output)
  })
})
