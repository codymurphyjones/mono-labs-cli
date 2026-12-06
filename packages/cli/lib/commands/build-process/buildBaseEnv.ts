import path from 'node:path'
import {
  ENV_FILES_LOCKED_VAR,
  ENV_FILES_VAR,
  INJECTED_KEYS_VAR,
  getInjectedEnvKeys,
  getLoadedEnvFiles,
  readEnvFiles,
  resolveEnvFiles,
} from '@mono-labs/project'
import { replaceTokens } from './dataLayer'

export type BaseEnvResult = {
  /** Environment children start from (real shell vars + this command's env files). */
  baseEnv: NodeJS.ProcessEnv
  /** Merged values from this command's env files, used to resolve `$KEY` refs. */
  keymap: Record<string, string>
  /** Absolute paths of the env files considered for this command. */
  files: string[]
  /** True when this command's own `envFiles` was ignored for a parent command's files. */
  inheritedFromParent: boolean
}

/** True when a parent mono command chose env files with `envFiles` and passed them down. */
export function parentLockedEnvFiles(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ENV_FILES_LOCKED_VAR] === '1' && env[ENV_FILES_VAR] !== undefined
}

/**
 * Build the base environment for a mono command, honoring a per-command `envFiles` list.
 *
 * Without `envFiles`, the files loaded at startup are kept as-is. With it, keys injected at
 * startup are stripped and the command's own files are loaded instead (real shell vars still win).
 *
 * When a parent mono command chose its files with `envFiles`, those files win: this command's
 * `envFiles` is ignored and the parent's files (loaded at startup from MONOLABS_ENV_FILES) are
 * kept, for this command and everything it launches.
 */
export function buildBaseEnv(configObject: any, _globalConfig: any = {}): BaseEnvResult {
  const commandFiles: unknown = configObject?.envFiles
  const inheritedFromParent = commandFiles !== undefined && parentLockedEnvFiles()

  if (commandFiles === undefined || inheritedFromParent) {
    const files = getLoadedEnvFiles()
    const injected = getInjectedEnvKeys()
    return {
      baseEnv: {
        ...process.env,
        [ENV_FILES_VAR]: files.join(path.delimiter),
        [INJECTED_KEYS_VAR]: injected.join(','),
      },
      keymap: readEnvFiles(files),
      files,
      inheritedFromParent,
    }
  }

  if (!Array.isArray(commandFiles)) {
    throw new Error(
      `"envFiles" for ${configObject?.name ?? 'command'} must be an array of file paths`
    )
  }

  const list = commandFiles.map((f) => String(replaceTokens(String(f))))
  const keymap = readEnvFiles(list)
  const files = resolveEnvFiles(list).map((f) => f.path)

  const baseEnv: NodeJS.ProcessEnv = { ...process.env }
  for (const key of getInjectedEnvKeys()) delete baseEnv[key]

  const injected: string[] = []
  for (const [key, value] of Object.entries(keymap)) {
    if (baseEnv[key] === undefined) {
      baseEnv[key] = value
      injected.push(key)
    }
  }

  baseEnv[ENV_FILES_VAR] = files.join(path.delimiter)
  baseEnv[INJECTED_KEYS_VAR] = injected.join(',')
  baseEnv[ENV_FILES_LOCKED_VAR] = '1'

  return { baseEnv, keymap, files, inheritedFromParent: false }
}

export default buildBaseEnv
