import os from 'node:os'

/**
 * A failure that knows which exit code mono should end with.
 *
 * Every runner rejects with this, and the top-level handler in `lib/index.ts` turns it into
 * `process.exitCode`. Nothing between the runner and that handler may swallow it.
 */
export class MonoCommandError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.name = 'MonoCommandError'
    // 0 would report success for a failure, so never allow it here.
    this.exitCode = Number.isInteger(exitCode) && exitCode > 0 ? exitCode : 1
  }
}

/** Shell convention: a child killed by a signal exits with 128 + the signal number. */
export function exitCodeFromChild(code: number | null, signal: NodeJS.Signals | null): number {
  if (signal) {
    const num = (os.constants.signals as Record<string, number>)[signal]
    return num ? 128 + num : 1
  }
  return code ?? 1
}

export function childFailure(
  cmd: string,
  code: number | null,
  signal: NodeJS.Signals | null,
  detail = ''
): MonoCommandError {
  const how = signal ? `was killed by signal ${signal}` : `exited with code ${code}`
  return new MonoCommandError(`${cmd} ${how}${detail}`, exitCodeFromChild(code, signal))
}

/** Exit code to use for any error reaching the top level. */
export function exitCodeOf(err: unknown): number {
  return err instanceof MonoCommandError ? err.exitCode : 1
}
