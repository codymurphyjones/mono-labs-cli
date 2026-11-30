import { spawn, type ChildProcess } from 'child_process'

// Track background processes so we can kill them on exit
export const bgChildren = new Set<ChildProcess>()

export function registerBackground(child: ChildProcess): void {
  bgChildren.add(child)
  // Forget the child the moment it is gone. Its pid belongs to the OS again, and Windows
  // reissues pids aggressively, so a later `taskkill /T /F` on a remembered pid can land on
  // an unrelated process tree.
  const forget = (): void => {
    bgChildren.delete(child)
  }
  child.once('exit', forget)
  child.once('close', forget)
  child.once('error', forget)
}

// Only signal a pid while the child is demonstrably still ours.
function isRunning(child: ChildProcess): boolean {
  return Boolean(child.pid) && child.exitCode === null && child.signalCode === null
}

/**
 * Kill a child and everything it started, if it is still running.
 * `detached` children lead their own process group on POSIX, so the whole group is signalled.
 */
export function killTree(child: ChildProcess, detached = false): void {
  if (!isRunning(child)) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: true,
        stdio: 'ignore',
        windowsHide: true,
      })
    } else if (detached) {
      process.kill(-(child.pid as number), 'SIGTERM')
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // ignore
  }
}

export function killAllBackground(): void {
  for (const child of Array.from(bgChildren)) {
    bgChildren.delete(child)
    // Registered children are always spawned `detached`.
    killTree(child, true)
  }
  bgChildren.clear()
}

let signalsRegistered = false
export function ensureSignalHandlers(): void {
  if (signalsRegistered) return
  signalsRegistered = true

  process.on('SIGINT', () => {
    killAllBackground()
    process.exit(130)
  })

  process.on('SIGTERM', () => {
    killAllBackground()
    process.exit(143)
  })

  // Handle process exit event - ensures cleanup on any exit path
  process.on('exit', () => {
    killAllBackground()
  })

  // Handle beforeExit - fires when event loop empties (before exit)
  process.on('beforeExit', () => {
    killAllBackground()
  })

  // Windows-specific: handle SIGHUP as fallback for terminal close
  if (process.platform === 'win32') {
    process.on('SIGHUP', () => {
      killAllBackground()
      process.exit(129)
    })
  }
}
