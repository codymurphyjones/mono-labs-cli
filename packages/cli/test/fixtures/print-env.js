#!/usr/bin/env node
/**
 * Prints selected env vars as one `[print-env] <label> {json}` line, for env tests.
 *
 *   node print-env.js KEY1 KEY2 ... [--label <label>]
 */
const args = process.argv.slice(2)
let label = 'env'
const keys = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--label') label = args[++i]
  else keys.push(args[i])
}
const out = {}
for (const k of keys) if (process.env[k] !== undefined) out[k] = process.env[k]
console.log(`[print-env] ${label} ${JSON.stringify(out)}`)
