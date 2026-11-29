# Change Guide: Per-command `envFiles`

This guide walks through the change that lets each `mono` command choose which env files it loads, and lets child processes see which files and keys `mono` injected.

---

## 1. The problem

Before this change, `mono` handled env files like this:

1. **Loaded once, for every command.** `packages/cli/lib/index.ts` called `loadMergedEnv()` at startup, before commander knew which command was running. It read `.env` and then `.env.local`, with `.env.local` winning, and wrote the result into `process.env`.
2. **Every child inherited all of it.** `runForeground` and `runBackground` spawned children from `process.env`. So deploys picked up developer overrides from `.env.local`. Once those values were in `process.env`, nothing could tell them apart from real shell variables, and that broke the filter in the app's `prepare.ts`.
3. **`$KEY` references only read `.env`.** `runMonoCommand` resolved `"$KEY"` values in the `environments` block by reading `.env` alone. That was inconsistent with step 1.
4. **The CDK stack loaded `.env.local` again.** `packages/project/src/stack/index.ts` calls `loadMergedEnv()` when it is imported, inside the child process. Even if `mono` had filtered `.env.local` out, the deploy would have reloaded it.

---

## 2. The new config

Add `envFiles` to any `.mono/*.json` command file. You can also set a global default in `.mono/config.json`.

```jsonc
// .mono/deploy.json: ignore developer overrides
{ "envFiles": [".env"], "actions": ["yarn workspace infra deploy"] }

// a file unique to this command
{ "envFiles": [".env", ".env.seed-demo"] }

// tokens work: `mono deploy staging` loads .env.staging
{ "envFiles": [".env", ".env.${arg}"] }

// load no env files at all
{ "envFiles": [] }

// .mono/config.json: global default (also used by the `mono <workspace> ...` fallback)
{ "envFiles": [".env"] }
```

### Rules

| Topic | Behavior |
|---|---|
| Resolution order | The command's `envFiles` → `config.json` `envFiles` → `[".env", ".env.local"]` |
| Ordering | Files load in order. Later files override earlier ones. |
| Paths | Relative to the project root (`process.cwd()`) |
| Precedence | Real shell variables beat file values. The `environments.dev/prod` block is applied on top of everything. |
| Missing files | A missing `.env` or `.env.local` is skipped silently. Any other listed file that is missing throws `Env file not found: <path>`. |
| `$KEY` refs | Resolve against the same file set the command loads |
| Backward compatibility | Commands without `envFiles` behave exactly as before |

### Variables passed to child processes

| Variable | Contents |
|---|---|
| `MONOLABS_ENV_FILES` | Resolved absolute paths of the files used, joined with the platform path delimiter (`;` on Windows, `:` elsewhere). An empty string means no files were loaded. |
| `MONOLABS_INJECTED_KEYS` | Comma-separated keys that came from env files, not from the shell |

> **Why not `MONO_`?** `runMonoCommand` copies every `MONO_*` key under each `envMap` prefix (for example `MONO_X` → `NEXT_PUBLIC_X`). Using the `MONOLABS_` prefix keeps these two variables from being copied that way.

---

## 3. File-by-file walkthrough

### 3.1 `packages/project/src/project/merge-env.ts` (core loader)

The single function was split into small pieces:

| Export | Purpose |
|---|---|
| `DEFAULT_ENV_FILES` | `['.env', '.env.local']` |
| `ENV_FILES_VAR` / `INJECTED_KEYS_VAR` | The `MONOLABS_*` variable names |
| `resolveEnvFiles(files?, cwd?)` | Turns names into `{ path, optional }[]`. A file is optional if its basename is `.env` or `.env.local`. |
| `readEnvFiles(files?, cwd?)` | **Pure** merge: parses each file with `dotenv.parse`, later files win, throws if a required file is missing. Does not touch `process.env`. |
| `envFilesFromEnv(env?)` | Parses `MONOLABS_ENV_FILES`. Returns `undefined` when the variable is unset and `[]` when it is an empty string. |
| `loadMergedEnv(files?)` | Same contract as before (injects into `process.env` without overwriting existing values), but now records which keys it injected and which files it used |
| `getInjectedEnvKeys()` / `getLoadedEnvFiles()` | Return what the last `loadMergedEnv()` call did |

`loadMergedEnv` picks its file list in this order:

```ts
const list = files ?? envFilesFromEnv() ?? DEFAULT_ENV_FILES;
```

This is what fixes the CDK case. `stack/index.ts` still calls `loadMergedEnv()` with no arguments. When `mono` spawned the process, `MONOLABS_ENV_FILES` is set, so the stack loads the command's files instead of the defaults. `stack/index.ts` itself did not need to change.

The new exports are re-exported from `packages/project/src/project/index.ts` and `packages/project/src/index.ts`.

### 3.2 `packages/cli/lib/index.ts` (startup)

```diff
-loadMergedEnv()
+const { config } = getMonoConfig() as any
+loadMergedEnv(config.envFiles)
```

- `getMonoConfig()` moved above the load so that the global `config.json` `envFiles` is used. If it is not set, the loader falls back to `MONOLABS_ENV_FILES` (for a `mono` launched by another `mono`) and then to the defaults.
- The `yarn workspace` fallback spawn now also passes `MONOLABS_ENV_FILES` and `MONOLABS_INJECTED_KEYS`.

### 3.3 `packages/cli/lib/commands/build-process/buildBaseEnv.ts` (new)

`buildBaseEnv(configObject, globalConfig)` returns `{ baseEnv, keymap, files }`:

- `baseEnv`: the environment children start from.
- `keymap`: merged file values, used to resolve `$KEY` references.
- `files`: absolute paths of the files used.

**When the command has no `envFiles`:**
- `baseEnv` is a copy of `process.env` (startup already loaded the files) plus the two `MONOLABS_*` variables.
- `keymap` is read from the same list startup used.

**When the command sets `envFiles`:**
1. Check that `envFiles` is an array.
2. Resolve `${...}` tokens in each entry with `replaceTokens`. The data layer already contains `arg` and the option values at this point.
3. Read the files with `readEnvFiles` to build `keymap`. A missing required file throws here.
4. Copy `process.env` and **delete every key that startup injected** (`getInjectedEnvKeys()`). This is the step that removes `.env.local` values.
5. Add the command's file values, but only where the key is still undefined, so shell variables still win.
6. Set `MONOLABS_ENV_FILES` and `MONOLABS_INJECTED_KEYS` to describe this command's files and keys.

### 3.4 `packages/cli/lib/commands/build-process/runMonoCommand.ts`

```diff
-const envPath = path.resolve(process.cwd(), '.env')
-const keymap = parseEnvFile(envPath)
+const { baseEnv, keymap, files: envFiles } = buildBaseEnv(configObject, config)
```

- `$KEY` lookups in `environments` now use `keymap`, so they see the same files the command loads.
- The `MONO_*` → `envMap` remapping scans `baseEnv` instead of `process.env`. A `MONO_*` key that came only from `.env.local` therefore stops being remapped when the command excludes `.env.local`.
- A new log line, `→ Env files: ...`, shows which files were used.
- `baseEnv` is passed to every runner call.

### 3.5 Runners

Both runners gained a trailing `baseEnv` parameter that defaults to `process.env`, so any other callers keep working unchanged:

```ts
// runForeground.ts
runForeground(cmd, envObj, _options = {}, baseEnv = process.env)
//   filterUnwantedEnvVars(baseEnv) instead of filterUnwantedEnvVars(process.env)

// runBackground.ts
runBackground(cmd, envObj, logName, attached, baseEnv = process.env)
//   spawn env: { ...baseEnv, ...expandedEnv }
```

### 3.6 Types, docs, and examples

- `cliFactory.ts`: added `envFiles?: string[]` to `MonoFileDefinition`.
- `docs/configuration.md`: added the `envFiles` rows to both field tables, a new **Env files** section, and a line in the cheat sheet.
- `docs/getting-started.md`: added a pointer to `envFiles` in the `.env` / `.env.local` section.
- `packages/project/README.md`: documented `loadMergedEnv(files?)`, `readEnvFiles`, `getInjectedEnvKeys`, and `getLoadedEnvFiles`.
- `.mono-exanples/deploy.json`: now includes `"envFiles": [".env"]` as an example.
- `packages/project/tsconfig.tsbuildinfo`: rewritten by the build because it is tracked in git.

---

## 4. Request flow

```
mono deploy staging
│
├─ index.ts: getMonoConfig() → loadMergedEnv(config.envFiles)
│    process.env gets .env (+ .env.local by default); injected keys are recorded
│
├─ cliFactory: parse args/options → mergeData (arg = "staging")
│
└─ runMonoCommand
     ├─ buildBaseEnv(deploy.json, config)
     │    envFiles: [".env", ".env.${arg}"] → [".env", ".env.staging"]
     │    baseEnv = process.env − startup-injected keys + .env/.env.staging values
     │    baseEnv.MONOLABS_ENV_FILES     = "<root>/.env;<root>/.env.staging"
     │    baseEnv.MONOLABS_INJECTED_KEYS = "A,B,..."
     ├─ environments.dev/prod applied on top ($KEY → keymap)
     └─ runForeground / runBackground spawn with { ...baseEnv, ...envObj }
          └─ child (e.g. CDK) calls loadMergedEnv()
               → reads MONOLABS_ENV_FILES → loads .env + .env.staging only
```

---

## 5. Using `MONOLABS_INJECTED_KEYS` in `prepare.ts`

```ts
const injected = new Set((process.env.MONOLABS_INJECTED_KEYS ?? '').split(',').filter(Boolean))

// keep only values that came from env files
const fromFiles = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => injected.has(k))
)
```

---

## 6. Verification performed

Both `packages/project` and `packages/cli` build with `tsc`. The checks below ran in a scratch project where `.env` set `A=base` and `MONO_X`, `.env.local` set `A=local` and `B=local`, and `.env.special` set `C=special`:

| Scenario | Result |
|---|---|
| No `envFiles` | `A=local B=local` (unchanged behavior) |
| `[".env"]` | `A=base`, `B` absent, `MONOLABS_INJECTED_KEYS=A,MONO_X` |
| `[".env", ".env.special"]` | `A=base C=special` |
| `[".env.${arg}"]` with `mono tok special` | Loads only `.env.special` |
| `[".env.missing"]` | `Env file not found: <path>` |
| `A=shell mono deploy` | `A=shell` (shell wins) |
| A child calling `loadMergedEnv()` under `[".env"]` | `B=undefined` (child honors `MONOLABS_ENV_FILES`) |
| The same loader run outside `mono` | `B=local` (defaults unchanged) |
| `config.json` `envFiles: [".env"]` with a command that sets no list | `A=base`, `B` absent |

**Not tested directly:** the actual `yarn workspace` fallback spawn. Only the startup load that it relies on was checked.

---

## 7. Known caveats

- **Exit code is still 0 on errors.** `cliFactory.ts` catches errors from a command (including the new missing-file error) and logs them without setting a non-zero exit code. This behavior predates this change.
- **Missing required files in `config.json` fail at startup.** If the global `envFiles` lists a file other than `.env` or `.env.local` and that file is missing, `mono` throws before any command runs.
- **`readEnv.ts` (`parseEnvFile`) is no longer used by `runMonoCommand`.** It was left in place.
