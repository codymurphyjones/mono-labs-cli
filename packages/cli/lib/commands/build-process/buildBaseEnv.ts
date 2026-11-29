import path from 'node:path'
import {
  DEFAULT_ENV_FILES,
  ENV_FILES_VAR,
  INJECTED_KEYS_VAR,
  envFilesFromEnv,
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
}

/**
 * Build the base environment for a mono command, honoring a per-command `envFiles` list.
 *
 * Without `envFiles`, the files loaded at startup are kept as-is. With it, keys injected at
 * startup are stripped and the command's own files are loaded instead (real shell vars still win).
 */
export function buildBaseEnv(configObject: any, globalConfig: any = {}): BaseEnvResult {
  const commandFiles: unknown = configObject?.envFiles

  if (commandFiles === undefined) {
    const startupList: string[] =
      globalConfig?.envFiles ?? envFilesFromEnv() ?? DEFAULT_ENV_FILES
    const files = getLoadedEnvFiles()
    const injected = getInjectedEnvKeys()
    return {
      baseEnv: {
        ...process.env,
        [ENV_FILES_VAR]: files.join(path.delimiter),
        [INJECTED_KEYS_VAR]: injected.join(','),
      },
      keymap: readEnvFiles(startupList),
      files,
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

  return { baseEnv, keymap, files }
}

export default buildBaseEnv
