import { ipcMain, shell, BrowserWindow } from 'electron'
import { playbackQueue } from '../app/services'

// The handlers that belong to no one feature: window chrome, the playback
// window's callbacks, and opening an external link. Each of these namespaces
// has only one or two handlers, so giving them files of their own would mean
// four files that are mostly import statements.
export function registerCommonIpc(): void {
  ipcMain.on('playback:sound-ended', () => {
    playbackQueue.release()
  })

  // Surfaces otherwise-silent playback failures (e.g. a blocked audio.play())
  // to this process's console, since the playback window is never shown and
  // has no visible devtools to check.
  ipcMain.on('playback:error', (_event, message: string) => {
    console.error('[playback]', message)
  })

  // Shared by the Settings and Library windows' custom titlebars, since
  // they're frameless and have no OS-provided close button.
  //
  // Resolved from the sender rather than the window registry on purpose: it
  // works for any frameless window without the registry needing to know which
  // ones have a titlebar.
  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  // Only ever asked to open the project's own pages. Checked here rather than
  // trusted from the renderer: shell.openExternal hands the string to the OS,
  // which will launch whatever handles its scheme (file:, custom protocols),
  // so a compromised renderer must not get to choose it.
  ipcMain.on('hud:open-url', (_event, url: unknown) => {
    if (typeof url === 'string' && isAllowedExternalUrl(url)) void shell.openExternal(url)
    else console.warn('[ipc] refused to open external URL:', url)
  })
}

const EXTERNAL_URL_PREFIXES = ['https://github.com/jodosh/multibotlabs/', 'https://labs.streambotty.com/']

function isAllowedExternalUrl(url: string): boolean {
  try {
    // Compared after URL normalizes it (scheme/host case, default port), and
    // every prefix ends in a path slash, so `https://github.com.evil/` or
    // `https://user@labs.streambotty.com.evil/` can't match.
    const href = new URL(url).href
    return EXTERNAL_URL_PREFIXES.some((prefix) => href.startsWith(prefix))
  } catch {
    return false
  }
}
