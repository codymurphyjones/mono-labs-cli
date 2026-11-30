import { spawn, type ChildProcess } from 'child_process'
import { replaceTokens } from '../dataLayer'
import { registerBackground } from './processManager'
import { writeLog } from '@mono-labs/shared'
import { childFailure } from './errors'

function createdExpandedEnv(envObj: Record<string, unknown>): Record<string, unknown> {
  const expandedEnv: Record<string, unknown> = {}
  for (const k of Object.keys(envObj)) {
    const v = envObj[k]
    expandedEnv[k] = typeof v === 'string' ? (replaceTokens(v) as string) : v
  }
  return expandedEnv
}

export function runBackground(
  cmd: string,
  envObj: Record<string, unknown> = {},
  logName = 'background',
  attached = false,
  baseEnv: NodeJS.ProcessEnv = process.env,
  onSpawn?: (child: ChildProcess) => void
): Promise<void> {
  const isWin = process.platform === 'win32'

  // Replace ${field} tokens in env values using dataLayer
  const expandedEnv = createdExpandedEnv(envObj)

  writeLog(`→ ${logName} action ${attached ? '(attached)' : ''}: ${cmd}`)

  // Replace in command string
  const outCmd = replaceTokens(cmd) as string
  console.log(`→ ${logName} action ${attached ? '(attached)' : ''}: ${outCmd}`)

  return new Promise((resolve, reject) => {
    const child = spawn(outCmd, {
      shell: true,
      stdio: attached ? 'inherit' : 'ignore',
      env: { ...baseEnv, ...(expandedEnv as any) },
      detached: !attached && !isWin,
      windowsHide: !attached && isWin,
    })

    if (!attached && !isWin) child.unref()

    // Only unattended children need tracking. The attached foreground child is awaited to
    // completion right below, so there is never anything left of it to clean up — and by the
    // time `runMonoCommand`'s `finally` fires, its pid is the OS's to reuse.
    if (!attached) registerBackground(child)
    onSpawn?.(child)

    child.once('error', (err) => {
      reject(err)
    })

    child.once('exit', (code, signal) => {
      if (code === 0 && !signal) return resolve()
      reject(childFailure(outCmd, code, signal))
    })
  })
}

export default runBackground
