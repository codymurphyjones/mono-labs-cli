import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

/** Files loaded when nothing else is configured. Missing defaults are skipped silently. */
export const DEFAULT_ENV_FILES = ['.env', '.env.local'];

/** Env var carrying the resolved env file list to child processes (path-delimiter separated). */
export const ENV_FILES_VAR = 'MONOLABS_ENV_FILES';

/** Env var carrying the comma-separated list of keys mono injected from env files. */
export const INJECTED_KEYS_VAR = 'MONOLABS_INJECTED_KEYS';

/**
 * Set to "1" by a mono command that picked its env files with `envFiles`. Nested mono commands
 * then keep MONOLABS_ENV_FILES and ignore their own `envFiles`.
 */
export const ENV_FILES_LOCKED_VAR = 'MONOLABS_ENV_FILES_LOCKED';

export type ResolvedEnvFile = { path: string; optional: boolean };

/**
 * Resolve env file names to absolute paths. The default names (.env, .env.local) are optional;
 * any other explicitly listed file is required and must exist.
 */
export function resolveEnvFiles(
	files: string[] = DEFAULT_ENV_FILES,
	cwd: string = process.cwd()
): ResolvedEnvFile[] {
	return files
		.filter((f) => typeof f === 'string' && f.trim().length > 0)
		.map((f) => ({
			path: path.resolve(cwd, f.trim()),
			optional: DEFAULT_ENV_FILES.includes(path.basename(f.trim())),
		}));
}

/**
 * Read and merge env files in order (later files win). Pure: does not touch process.env.
 * Throws if a required (non-default) file is missing.
 */
export function readEnvFiles(
	files: string[] = DEFAULT_ENV_FILES,
	cwd: string = process.cwd()
): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const file of resolveEnvFiles(files, cwd)) {
		if (!fs.existsSync(file.path)) {
			if (file.optional) continue;
			throw new Error(`Env file not found: ${file.path}`);
		}
		Object.assign(merged, dotenv.parse(fs.readFileSync(file.path)));
	}
	return merged;
}

/** Parse the MONOLABS_ENV_FILES value; returns undefined when unset. Empty string means "no files". */
export function envFilesFromEnv(
	env: NodeJS.ProcessEnv = process.env
): string[] | undefined {
	const raw = env[ENV_FILES_VAR];
	if (raw === undefined) return undefined;
	return raw.split(path.delimiter).filter(Boolean);
}

let injectedKeys: string[] = [];
let loadedFiles: string[] = [];

/** Parse the MONOLABS_INJECTED_KEYS value into a key list. */
function parseKeyList(raw: string | undefined): string[] {
	return (raw ?? '')
		.split(',')
		.map((k) => k.trim())
		.filter(Boolean);
}

/** Like readEnvFiles, but skips files that are missing or unreadable instead of throwing. */
function readEnvFilesLenient(files: string[]): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const file of files) {
		try {
			Object.assign(merged, dotenv.parse(fs.readFileSync(file)));
		} catch {
			// provenance check only: an unreadable file just can't confirm its values
		}
	}
	return merged;
}

/**
 * Keys in `env` that were injected from env files (by an earlier load in this process or by a
 * parent mono process), as opposed to real shell variables.
 *
 * Provenance travels in MONOLABS_INJECTED_KEYS, together with MONOLABS_ENV_FILES naming the
 * files the values came from. A listed key whose current value no longer matches those files
 * was overridden after injection (e.g. `DB_HOST=x mono ...` in a parent's action), so it
 * counts as a real variable again.
 */
export function injectedKeysFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
	const listed = parseKeyList(env[INJECTED_KEYS_VAR]).filter((k) => env[k] !== undefined);
	if (listed.length === 0) return [];
	const sourceValues = readEnvFilesLenient(envFilesFromEnv(env) ?? []);
	return listed.filter((k) => !(k in sourceValues) || sourceValues[k] === env[k]);
}

/** Keys the last loadMergedEnv() call injected into process.env (i.e. not real shell vars). */
export function getInjectedEnvKeys(): string[] {
	return [...injectedKeys];
}

/** Absolute paths of the files the last loadMergedEnv() call considered. */
export function getLoadedEnvFiles(): string[] {
	return [...loadedFiles];
}

/**
 * Load env files into process.env without overwriting real variables.
 * File list: `files` arg → MONOLABS_ENV_FILES (set by a parent mono process) → .env + .env.local.
 *
 * Values injected earlier (by a previous call or a parent mono process, per
 * MONOLABS_INJECTED_KEYS) are not real variables: they are removed first, so the selected files
 * replace them. Afterwards MONOLABS_ENV_FILES and MONOLABS_INJECTED_KEYS in process.env describe
 * this load, so later loads and child processes keep the provenance.
 */
export function loadMergedEnv(files?: string[]): NodeJS.ProcessEnv {
	const list = files ?? envFilesFromEnv() ?? DEFAULT_ENV_FILES;
	const merged = readEnvFiles(list); // may throw: do it before touching process.env

	for (const key of injectedKeysFromEnv(process.env)) delete process.env[key];

	loadedFiles = resolveEnvFiles(list).map((f) => f.path);
	injectedKeys = [];

	for (const [key, value] of Object.entries(merged)) {
		if (process.env[key] === undefined) {
			process.env[key] = value;
			injectedKeys.push(key);
		}
	}

	process.env[ENV_FILES_VAR] = loadedFiles.join(path.delimiter);
	process.env[INJECTED_KEYS_VAR] = injectedKeys.join(',');
	return process.env;
}
