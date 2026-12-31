import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource/instrument-serif/400-italic.css'
import '@xterm/xterm/css/xterm.css'
import './styles/globals.css'
import '../../../../protocol/artifacthost/scrollbars.js'

// Side-effect import: applies saved appearance prefs (effects, zoom, fonts) to
// the document root at startup, keeping it aligned with the pre-paint script.
import './lib/appearance'
import { clientRuntime } from './lib/clientRuntime'
import { publicShareToken } from './lib/publicShare'
import { observeReactTimings } from './lib/reactTimings'

if (import.meta.env.DEV) observeReactTimings()

// A public link is a page of its own. It loads none of the workspace, so
// opening one never connects, signs in or counts as opening the app.
const token = clientRuntime.kind === 'web' ? publicShareToken(window.location.pathname) : null
if (token === null) void import('./workspace')
else void import('./share').then(({ mountPublicShare }) => mountPublicShare(token))
