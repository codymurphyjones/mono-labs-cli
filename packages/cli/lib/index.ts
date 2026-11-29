import {
  loadMergedEnv,
  getInjectedEnvKeys,
  getLoadedEnvFiles,
  ENV_FILES_VAR,
  INJECTED_KEYS_VAR,
} from '@mono-labs/project'
import { writeLog } from '@mono-labs/shared'

import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

import { program } from './app'
import './commands/prune/index'
import './commands/build-process/index'
import { getMonoConfig } from './commands/loadFromRoot'
import { executeCommandsIfWorkspaceAction } from './commands/build-process/test'

const { config } = getMonoConfig() as any

// Global default from .mono/config.json `envFiles`; falls back to MONOLABS_ENV_FILES, then .env + .env.local
loadMergedEnv(config.envFiles)

const homeBin = path.join(os.homedir(), 'bin')
const PATH = [homeBin, process.env.PATH].filter(Boolean).join(path.delimiter)

const workspacemap = config.workspace?.packageMaps || {}
const preactions = config.workspace?.preactions || []
const envMapList: string[] = config.envMap ?? ['FAILURE']

program.on('command:*', (operands: string[]) => {
  const [cmd] = operands
  const raw = process.argv.slice(2)
  const i = raw.indexOf(cmd)
  const tokens = i >= 0 ? raw.slice(i) : operands

  const workspace = workspacemap[tokens[0]] || tokens[0]
  const rest = tokens.slice(1)

  const envKeys = Object.keys(process.env).filter((k) => k.startsWith('MONO_'))
  const envObj: Record<string, string | undefined> = {}

  envKeys.forEach((k) => {
    envMapList.forEach((item) => {
      envObj[k.replace('MONO', item)] = process.env[k]
    })
  })

  const args = ['workspace', workspace, ...rest]

  console.error(`Unknown command. Falling back2 to: yarn ${args.join(' ')}`)
  executeCommandsIfWorkspaceAction(args, preactions, envObj)

  const child = spawn('yarn', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      ...envObj,
      PATH,
      [ENV_FILES_VAR]: getLoadedEnvFiles().join(path.delimiter),
      [INJECTED_KEYS_VAR]: getInjectedEnvKeys().join(','),
    },
  })

  child.on('exit', (code) => {
    writeLog('Child process exited with code:', code)
    process.exitCode = code ?? 1
  })
})

program.parse()
