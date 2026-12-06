/**
 * Env file selection and provenance for @mono-labs/cli.
 *
 * Each test builds a throwaway project (package.json, .mono/*.json, env files) in a temp dir and
 * drives the real CLI there. Commands print the env they received via test/fixtures/print-env.js.
 *
 * Requires a built CLI (`yarn workspace @mono-labs/cli test` builds first).
 */
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const MONO_BIN = path.resolve(__dirname, '../bin/mono.js')
const PRINT_ENV = path.resolve(__dirname, 'fixtures/print-env.js')
const PROJECT = path.resolve(__dirname, '../../project/dist/index.js')

const node = JSON.stringify(process.execPath)
const mono = `${node} ${JSON.stringify(MONO_BIN)}`
const printEnv = (keys) => `${node} ${JSON.stringify(PRINT_ENV)} ${keys.join(' ')}`

const ENV_KEYS = [
  'AWS_PROFILE',
  'DB_HOST',
  'DEV_ONLY',
  'SHELL_VAR',
  'MONOLABS_INJECTED_KEYS',
]

function makeProject({ envFiles = {}, commands = {}, config = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mono-env-'))
  fs.mkdirSync(path.join(dir, '.mono'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'env-test', private: true }))
  fs.writeFileSync(path.join(dir, '.mono/config.json'), JSON.stringify(config))
  for (const [name, body] of Object.entries(commands)) {
    fs.writeFileSync(path.join(dir, `.mono/${name}.json`), JSON.stringify(body))
  }
  for (const [name, body] of Object.entries(envFiles)) {
    fs.writeFileSync(path.join(dir, name), body)
  }
  return dir
}

/** Env of the test runner minus anything that would leak into the scenarios. */
function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const k of [...ENV_KEYS, 'CDK_DEPLOY_PROFILE', 'MONOLABS_ENV_FILES', 'MONOLABS_ENV_FILES_LOCKED'])
    delete env[k]
  return { ...env, ...extra }
}

function run(cwd, args, extraEnv) {
  const result = spawnSync(process.execPath, [MONO_BIN, ...args], {
    cwd,
    env: cleanEnv(extraEnv),
    encoding: 'utf8',
    timeout: 60_000,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  assert.equal(result.status, 0, output)
  return output
}

/** Parsed `[print-env] <label> {...}` lines, keyed by label. */
function printed(output) {
  const out = {}
  for (const m of output.matchAll(/^\[print-env\] (\S+) (.*)$/gm)) out[m[1]] = JSON.parse(m[2])
  return out
}

const DEV = '.env.development'
const PROD = '.env.production'
const envFiles = {
  [DEV]: 'AWS_PROFILE=dev-account\nDB_HOST=dev-db\nDEV_ONLY=1\n',
  [PROD]: 'AWS_PROFILE=prod-account\nDB_HOST=prod-db\n',
}

describe('per-command AWS profile', () => {
  test('a command whose env files select a profile runs with that profile', () => {
    const dir = makeProject({
      envFiles,
      config: { envFiles: [DEV] },
      commands: {
        deploy: { envFiles: [PROD], actions: [`${printEnv(['AWS_PROFILE'])} --label deploy`] },
      },
    })
    const output = run(dir, ['deploy'])
    assert.match(output, /Using AWS profile: prod-account/)
    assert.equal(printed(output).deploy.AWS_PROFILE, 'prod-account')
  })

  test('a real shell AWS_PROFILE still wins over the command env files', () => {
    const dir = makeProject({
      envFiles,
      config: { envFiles: [DEV] },
      commands: {
        deploy: { envFiles: [PROD], actions: [`${printEnv(['AWS_PROFILE'])} --label deploy`] },
      },
    })
    const output = run(dir, ['deploy'], { AWS_PROFILE: 'from-shell' })
    assert.equal(printed(output).deploy.AWS_PROFILE, 'from-shell')
  })

  test('the environments block wins over shell and env files', () => {
    const dir = makeProject({
      envFiles,
      commands: {
        deploy: {
          envFiles: [PROD],
          environments: { dev: { AWS_PROFILE: 'from-config' } },
          actions: [`${printEnv(['AWS_PROFILE'])} --label deploy`],
        },
      },
    })
    const output = run(dir, ['deploy'], { AWS_PROFILE: 'from-shell' })
    assert.equal(printed(output).deploy.AWS_PROFILE, 'from-config')
  })

  test('a $KEY ref in the environments block resolves against the env files', () => {
    const dir = makeProject({
      envFiles: { ...envFiles, '.env.ref': 'DEPLOY_PROFILE=ref-account\n' },
      commands: {
        deploy: {
          envFiles: ['.env.ref'],
          environments: { dev: { AWS_PROFILE: '$DEPLOY_PROFILE' } },
          actions: [`${printEnv(['AWS_PROFILE'])} --label deploy`],
        },
      },
    })
    assert.equal(printed(run(dir, ['deploy'])).deploy.AWS_PROFILE, 'ref-account')
  })

  test('a shell AWS_PROFILE wins over a CDK_DEPLOY_PROFILE from env files', () => {
    const dir = makeProject({
      envFiles: { '.env.cdk': 'CDK_DEPLOY_PROFILE=file-cdk\n' },
      commands: {
        deploy: { envFiles: ['.env.cdk'], actions: [`${printEnv(['AWS_PROFILE'])} --label deploy`] },
      },
    })
    const output = run(dir, ['deploy'], { AWS_PROFILE: 'from-shell' })
    assert.equal(printed(output).deploy.AWS_PROFILE, 'from-shell')
  })
})

describe('nested mono commands', () => {
  const commands = {
    // Parent picks the development files; the nested command asks for production.
    outer: { envFiles: [DEV], actions: [`${mono} inner`] },
    inner: { envFiles: [PROD], actions: [`${printEnv(ENV_KEYS)} --label inner`] },
    // Nested command with no envFiles of its own.
    outerInherit: { envFiles: [PROD], actions: [`${mono} innerInherit`] },
    innerInherit: { actions: [`${printEnv(ENV_KEYS)} --label innerInherit`] },
    // Three levels: the middle command has no envFiles, the leaf asks for development.
    top: { envFiles: [PROD], actions: [`${mono} middle`] },
    middle: { actions: [`${mono} leaf`] },
    leaf: { envFiles: [DEV], actions: [`${printEnv(ENV_KEYS)} --label leaf`] },
    // Parent without envFiles (default files): the nested command's envFiles apply.
    plainOuter: { actions: [`${mono} inner`] },
  }

  test("a parent's envFiles win over the nested command's own envFiles", () => {
    const dir = makeProject({ envFiles, commands })
    const output = run(dir, ['outer'])
    const env = printed(output).inner
    assert.equal(env.DB_HOST, 'dev-db')
    assert.equal(env.AWS_PROFILE, 'dev-account')
    assert.equal(env.DEV_ONLY, '1')
    assert.match(output, /this command's envFiles ignored/)
  })

  test('a nested command without envFiles inherits the parent selection', () => {
    const dir = makeProject({ envFiles, config: { envFiles: [DEV] }, commands })
    const env = printed(run(dir, ['outerInherit'])).innerInherit
    assert.equal(env.DB_HOST, 'prod-db')
    assert.equal(env.DEV_ONLY, undefined)
  })

  test("the parent's selection holds through every level", () => {
    const dir = makeProject({ envFiles, commands })
    const env = printed(run(dir, ['top'])).leaf
    assert.equal(env.DB_HOST, 'prod-db')
    assert.equal(env.DEV_ONLY, undefined)
  })

  test("without a parent's envFiles the nested command's envFiles apply, without leaks", () => {
    const dir = makeProject({
      envFiles: { ...envFiles, '.env': 'DB_HOST=dev-db\nDEV_ONLY=1\n' },
      commands,
    })
    const env = printed(run(dir, ['plainOuter'])).inner
    assert.equal(env.DB_HOST, 'prod-db')
    assert.equal(env.AWS_PROFILE, 'prod-account')
    assert.equal(env.DEV_ONLY, undefined, 'value only in the default .env must not leak')
  })

  test('real shell variables still win in nested commands', () => {
    const dir = makeProject({ envFiles, commands })
    const env = printed(run(dir, ['outer'], { DB_HOST: 'shell-db', SHELL_VAR: 'kept' })).inner
    assert.equal(env.DB_HOST, 'shell-db')
    assert.equal(env.SHELL_VAR, 'kept')
    assert.ok(!env.MONOLABS_INJECTED_KEYS.split(',').includes('DB_HOST'))
  })
})

describe('loadMergedEnv provenance', () => {
  // Runs in a child so process.env and the module state start clean.
  function inChild(dir, script, extraEnv) {
    const code = `const p = require(${JSON.stringify(PROJECT)});\n${script}`
    const result = spawnSync(process.execPath, ['-e', code], {
      cwd: dir,
      env: cleanEnv(extraEnv),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  test('repeated loads replace earlier injected values and keep tracking them', () => {
    const dir = makeProject({ envFiles })
    const out = inChild(
      dir,
      `p.loadMergedEnv([${JSON.stringify(DEV)}]);
       p.loadMergedEnv([${JSON.stringify(PROD)}]);
       const second = p.getInjectedEnvKeys();
       p.loadMergedEnv([${JSON.stringify(PROD)}]);
       console.log(JSON.stringify({
         second, third: p.getInjectedEnvKeys(),
         DB_HOST: process.env.DB_HOST, DEV_ONLY: process.env.DEV_ONLY ?? null,
         injectedVar: process.env.MONOLABS_INJECTED_KEYS,
       }))`
    )
    assert.deepEqual(out.second.sort(), ['AWS_PROFILE', 'DB_HOST'])
    assert.deepEqual(out.third.sort(), ['AWS_PROFILE', 'DB_HOST'])
    assert.equal(out.DB_HOST, 'prod-db')
    assert.equal(out.DEV_ONLY, null)
    assert.deepEqual(out.injectedVar.split(',').sort(), ['AWS_PROFILE', 'DB_HOST'])
  })

  test('an inherited key overridden after injection counts as a real variable', () => {
    const dir = makeProject({ envFiles })
    const out = inChild(
      dir,
      `p.loadMergedEnv([${JSON.stringify(PROD)}]);
       console.log(JSON.stringify({ DB_HOST: process.env.DB_HOST, AWS_PROFILE: process.env.AWS_PROFILE }))`,
      {
        // As a parent mono would pass it, but DB_HOST was then overridden inline (`DB_HOST=x mono ...`)
        MONOLABS_ENV_FILES: path.join(dir, DEV),
        MONOLABS_INJECTED_KEYS: 'AWS_PROFILE,DB_HOST,DEV_ONLY',
        AWS_PROFILE: 'dev-account',
        DB_HOST: 'inline-override',
        DEV_ONLY: '1',
      }
    )
    assert.equal(out.DB_HOST, 'inline-override')
    assert.equal(out.AWS_PROFILE, 'prod-account')
  })
})
