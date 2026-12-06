import { runForeground } from './runners/runForeground'
import { runBackground } from './runners/runBackground'
import { killAllBackground, killTree } from './runners/processManager'
import type { ChildProcess } from 'node:child_process'
import { getMonoConfig } from '../loadFromRoot'
import { buildBaseEnv } from './buildBaseEnv'
import { mergeData } from './dataLayer'
import { writeLog } from '@mono-labs/shared'
import { INJECTED_KEYS_VAR } from '@mono-labs/project'

export function getAllowAllKeys(cfg: any): string[] {
  const decls = cfg.options ?? {}
  return Object.entries(decls)
    .filter(
      ([, v]) =>
        Boolean((v as any)?.allowAll) &&
        Array.isArray((v as any)?.options) &&
        (v as any).options.length > 0
    )
    .map(([k]) => k)
}

const PROFILE_KEYS = ['CDK_DEPLOY_PROFILE', 'AWS_PROFILE'] as const

/**
 * AWS profile for a command. Highest priority first:
 *  1. the command's `environments` block (direct config, `$KEY` refs already resolved)
 *  2. real shell variables
 *  3. values from the command's env files
 * Within each source CDK_DEPLOY_PROFILE wins over AWS_PROFILE.
 */
export function resolveAwsProfile(
  envConfig: Record<string, any>,
  baseEnv: NodeJS.ProcessEnv
): string {
  return resolveAwsProfileWithSource(envConfig, baseEnv).profile
}

export type AwsProfileSource = 'config' | 'shell' | 'files' | 'default'

export function resolveAwsProfileWithSource(
  envConfig: Record<string, any>,
  baseEnv: NodeJS.ProcessEnv
): { profile: string; source: AwsProfileSource } {
  const injected = new Set((baseEnv[INJECTED_KEYS_VAR] ?? '').split(',').filter(Boolean))
  const fromConfig = (k: string) => envConfig[k]
  const fromShell = (k: string) => (injected.has(k) ? undefined : baseEnv[k])
  const fromFiles = (k: string) => (injected.has(k) ? baseEnv[k] : undefined)

  const sources: [AwsProfileSource, (k: string) => unknown][] = [
    ['config', fromConfig],
    ['shell', fromShell],
    ['files', fromFiles],
  ]
  for (const [source, read] of sources) {
    for (const key of PROFILE_KEYS) {
      const value = read(key)
      if (typeof value === 'string' && value.trim()) return { profile: value, source }
    }
  }
  return { profile: 'default', source: 'default' }
}

/**
 * Record in baseEnv whether the AWS_PROFILE mono hands to children is injected. A profile from
 * env files or the 'default' fallback is injected, so a nested mono command may replace it; one
 * from the shell or the environments block is explicit and is kept like a shell variable.
 */
function markAwsProfileProvenance(baseEnv: NodeJS.ProcessEnv, source: AwsProfileSource): void {
  const keys = (baseEnv[INJECTED_KEYS_VAR] ?? '').split(',').filter((k) => k && k !== 'AWS_PROFILE')
  if (source === 'files' || source === 'default') keys.push('AWS_PROFILE')
  baseEnv[INJECTED_KEYS_VAR] = keys.join(',')
}

/**
 * Orchestrate execution of a single mono command definition.
 * Phases:
 *  1. Preactions (sequential, blocking) via runForeground
 *  2. Actions (background except last; last attached) via runBackground
 * Environment selection based on --stage flag and injection of AWS_PROFILE.
 */
export async function runMonoCommand(configObject: any, options: any = {}): Promise<void> {
  const { config } = getMonoConfig() as { config: any }
  const devConfig = configObject.environments?.dev ?? {}
  writeLog('configObject:', JSON.stringify(configObject, null, 2))
  mergeData({ ...options })

  // Resolve which env files this command loads (per-command `envFiles` or the defaults)
  const { baseEnv, keymap, files: envFiles, inheritedFromParent } = buildBaseEnv(configObject, config)

  const prodConfig = configObject.environments?.prod ?? {}
  const envObjBase: Record<string, any> = options.prod ? { ...prodConfig } : { ...devConfig }

  Object.keys(envObjBase).forEach((k) => {
    if (
      typeof envObjBase[k] === 'string' &&
      envObjBase[k].startsWith('$') &&
      !envObjBase[k].startsWith('${')
    ) {
      const refKey = envObjBase[k].substring(1)
      envObjBase[k] = (keymap as any)[refKey] || ''
    }
  })
  const { profile: awsProfile, source: awsProfileSource } = resolveAwsProfileWithSource(
    envObjBase,
    baseEnv
  )
  envObjBase.AWS_PROFILE = awsProfile
  markAwsProfileProvenance(baseEnv, awsProfileSource)

  const envKeys = Object.keys(baseEnv).filter((k) => k.startsWith('MONO_'))
  const envMapList = config.envMap ?? ['FAILURE']
  const combinedEnv = { ...baseEnv, ...envObjBase }
  const envMapVals: Record<string, any> = {}

  envKeys.forEach((k) => {
    envMapList.forEach((item: string) => {
      envMapVals[k.replace('MONO', item)] = (combinedEnv as any)[k]
    })
  })

  const envObj = { ...envObjBase, ...envMapVals }

  const preactions: string[] = configObject.preactions ?? []
  const actions: string[] = configObject.actions ?? []

  console.log(`→ Executing mono command: ${configObject.name || 'Unnamed Command'}`)
  console.log(`→ Using AWS profile: ${awsProfile}`)
  console.log(`→ Using environment: ${options.stage ? 'stage' : 'dev'}`)
  console.log(
    `→ Env files: ${envFiles.length ? envFiles.join(', ') : '(none)'}` +
      (inheritedFromParent ? " (from parent mono command; this command's envFiles ignored)" : '')
  )
  console.log('→ Environment variables:', envObj)

  // Run preactions sequentially
  for (const cmd of preactions) {
    await runForeground(cmd, envObj, {}, baseEnv)
  }

  if (actions.length === 0) return

  const bg = actions.slice(0, -1)
  const fg = actions[actions.length - 1]

  // A background action that fails while the foreground is still running fails the whole
  // command: the foreground is stopped and mono exits with the background's code. Once the
  // foreground is done, background exits are caused by our own cleanup kill and are ignored.
  let stopping = false
  let fgChild: ChildProcess | undefined
  let failBackground: (err: unknown) => void = () => {}
  const backgroundFailed = new Promise<never>((_, reject) => {
    failBackground = reject
  })
  backgroundFailed.catch(() => {}) // only observed through the race below

  for (const cmd of bg) {
    runBackground(cmd, envObj, 'background', false, baseEnv).catch((err) => {
      if (stopping) return
      console.error(`✖ Background action failed: ${(err as Error)?.message ?? err}`)
      failBackground(err)
    })
  }

  try {
    await Promise.race([
      runBackground(fg, envObj, 'foreground', true, baseEnv, (child) => {
        fgChild = child
      }),
      backgroundFailed,
    ])
  } finally {
    stopping = true
    if (fgChild) killTree(fgChild)
    killAllBackground()
  }
}

export default runMonoCommand
