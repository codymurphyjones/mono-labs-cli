#!/usr/bin/env node
/**
 * Fake process driven by `.mono/unit-test.json` (`yarn mono unit-test`).
 *
 * Each preaction/action of the unit-test command runs this script with its own --role.
 * The flags the user passes to `yarn mono unit-test` are forwarded through mono's token
 * replacement, so a single CLI invocation can make any one phase misbehave.
 *
 *   --role <preaction|background|action>   which phase this invocation represents
 *   --fail-at <none|preaction|background|action>
 *                                          the phase that should fail (default: none)
 *   --code <n>                             exit code used when failing (default: 1)
 *   --message <text>                       error text written to stderr when failing
 *   --mode <exit|throw|signal>             how to fail: exit(code), uncaught throw, or kill self
 *   --duration <ms>                        how long the foreground action runs (default: 0)
 *
 * Every invocation prints a `[fake-process]` marker line so tests can tell which phases ran.
 */

function readArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      out[token.slice(2)] = ''
    } else {
      out[token.slice(2)] = next
      i++
    }
  }
  return out
}

const args = readArgs(process.argv.slice(2))
const role = args.role || 'action'
// `--fail true` (mono's boolean --fail flag) is shorthand for failing the foreground action.
const failAt =
  args['fail-at'] && args['fail-at'] !== 'none'
    ? args['fail-at']
    : args.fail === 'true'
      ? 'action'
      : 'none'
const code = args.code === undefined || args.code === '' ? 1 : Number(args.code)
const message = args.message || `fake ${role} failed`
const mode = args.mode || 'exit'
const duration = role === 'action' && args.duration ? Number(args.duration) : 0

function mark(status) {
  console.log(`[fake-process] role=${role} status=${status}`)
}

function fail() {
  mark('fail')
  if (mode === 'throw') throw new Error(message)
  console.error(message)
  if (mode === 'signal') {
    process.kill(process.pid, 'SIGTERM')
    return
  }
  process.exit(code)
}

mark('start')
setTimeout(() => {
  if (failAt === role) return fail()
  mark('ok')
}, duration)
