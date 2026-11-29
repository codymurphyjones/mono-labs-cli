import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

/** Files loaded when nothing else is configured. Missing defaults are skipped silently. */
export const DEFAULT_ENV_FILES = ['.env', '.env.local'];

/** Env var carrying the resolved env file list to child processes (path-delimiter separated). */
export const ENV_FILES_VAR = 'MONOLABS_ENV_FILES';

/** Env var carrying the comma-separated list of keys mono injected from env files. */
export const INJECTED_KEYS_VAR = 'MONOLABS_INJECTED_KEYS';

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

/** Keys the last loadMergedEnv() call injected into process.env (i.e. not real shell vars). */
export function getInjectedEnvKeys(): string[] {
	return [...injectedKeys];
}

/** Absolute paths of the files the last loadMergedEnv() call considered. */
export function getLoadedEnvFiles(): string[] {
	return [...loadedFiles];
}

/**
 * Load env files into process.env without overwriting existing (real) variables.
 * File list: `files` arg → MONOLABS_ENV_FILES (set by a parent mono process) → .env + .env.local.
 */
export function loadMergedEnv(files?: string[]): NodeJS.ProcessEnv {
	const list = files ?? envFilesFromEnv() ?? DEFAULT_ENV_FILES;
	const merged = readEnvFiles(list);

	loadedFiles = resolveEnvFiles(list).map((f) => f.path);
	injectedKeys = [];

	for (const [key, value] of Object.entries(merged)) {
		if (process.env[key] === undefined) {
			process.env[key] = value;
			injectedKeys.push(key);
		}
	}
	return process.env;
}
