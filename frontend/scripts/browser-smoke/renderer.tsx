import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PreviewPanel, PREVIEW_PANEL_WIDTH } from '@/components/session/PreviewPanel'
import { SideBrowser } from '@/lib/sideBrowser'
import { BrowserProfileImport } from '@/components/browser/BrowserProfileImport'
import { exerciseProfileImport } from './profiles-ui'
import { exerciseBrowserIdentity } from './identity'
import { exerciseLinkedInNavigation } from './linkedin'
import { exercisePreviewLinks } from './links'
import '@/styles/globals.css'
import { exerciseBrowserLifecycle } from './lifecycle'
import { exercisePasswords } from './passwords'
import { exerciseBrowserLayout } from './layout'
import { exerciseAnnotations } from './annotations'
import { exerciseSidePanelTabs } from './side-panel'
import { exercisePluginViews } from './plugin-views'
import { exerciseMarketplace } from './marketplace'
import { exerciseEnvironmentPublish } from './environment-publish'
import { exerciseCloudDesktopExecution } from './cloud-desktop-execution'
import { exerciseCloudThreadHistory } from './cloud-thread-history'
import { exerciseMermaid } from './mermaid'
import { exerciseModelPicker } from './model-picker'
import { exerciseKeyboardFocus } from './keyboard-focus'
import { exerciseSessionConfig } from './session-config'
import { exerciseComposerSend } from './composer-send'
import { exerciseComposerSkills } from './composer-skills'
import { exerciseComposerWrap } from './composer-wrap'
import { exerciseComposerSuggestion } from './composer-suggestion'
import { exerciseToolLabelReveal } from './tool-label-reveal'
import { exerciseComposerSendMenu } from './composer-send-menu'
import { exerciseTooltips } from './tooltips'
import { exerciseFolderDrop } from './folder-drop'
import { exerciseComposerAttachments } from './composer-attachments'
import { exerciseChatHistory } from './chat-history'
import { exerciseBotWelcome } from './bot-welcome'
import { exerciseBotChat } from './bot-chat'
import { exerciseBotPanel } from './bot-panel'
import { exerciseLoops } from './loops'
import { exerciseSendAppear } from './send-appear'
import { exerciseBotsLive } from './bots-live'
import { exerciseBotFaces } from './bot-faces'
import { exerciseConnectCard } from './connect-card'
import { exerciseAccentText } from './accent-text'
import { exerciseAppNavigation } from './app-navigation'
import { exerciseCanvas } from './canvas'
import { exerciseCanvasFormat } from './canvas-format'
import { exerciseCanvasPages } from './canvas-pages'
import { exerciseImages } from './images'
import { exerciseMarkdownDocuments } from './markdown-documents'
import { exerciseSpreadsheetReload } from './spreadsheet-reload'
import { exercisePresentations } from './presentations'
import { exerciseWordDocuments } from './word-documents'
import { exerciseBotArtifactDelivery } from './bot-artifact-delivery'
import { clientRuntime } from '@/lib/clientRuntime'
import { exerciseMarkdownArtifacts } from './markdown-artifacts'
import { exerciseBrowserAppearance } from './appearance'
import { exerciseAddressBar } from './address-bar'
import { exerciseGooglePasskeys } from './google-passkeys'
import { exerciseClaudeVoice } from './claude-voice'
import { exerciseConnectionSecurity } from './connection-security'
import { exerciseBrowserVisibility } from './browser-visibility'
import { exerciseRepoStatus } from './repo-status'
import { exerciseBrowserStartup } from './browser-startup'
import { apiBaseUrl, apiWebSocketProtocols, setApiAuthToken, setApiBaseUrl } from '@/lib/api/client'
import type { DictationEvent } from '@shared/dictation'

declare global {
  interface Window {
    smoke: {
      openedURLs(): Promise<string[]>
      popupBounds(id: number): Promise<{ x: number; y: number; width: number; height: number } | null>
      popupURLs(): Promise<string[]>
      tabURLs(): Promise<string[]>
      claudeFixture(delay?: boolean): Promise<{ active: number; opened: number; results: number }>
      claudeOwner(): Promise<boolean>
      claudeNavigation(): Promise<boolean>
      claudeWindows(): Promise<{ visible: boolean; focused: boolean; privilegedPage: boolean }[]>
      backend(): Promise<string>
      browserExists(id: number): Promise<boolean>
      hybrid: boolean
      navigationProbe(enabled?: boolean): Promise<{ url: string; webContentsId: number }[]>
      passwordStore(): Promise<{ count: number; plaintext: boolean }>
      pointer(type: string, x: number, y: number, button?: 'left' | 'right'): Promise<void>
      key(key: string, modifiers?: string[], contentsId?: number): Promise<void>
      wheel(x: number, y: number, deltaY: number, control?: boolean): Promise<void>
      capture(name?: string): Promise<void>
      fileDownload(): Promise<string>
      paint(name: string, rect?: { x: number; y: number; width: number; height: number }): Promise<{ contrast: number; inkPixels: number; frames: number; paintedAt: number }>
      reducedMotion(reduce: boolean): Promise<void>
      resize(width: number, height: number): Promise<void>
      dropFolder(x: number, y: number): Promise<string>
      dictationAvailable(available: boolean): void
      dictation(event: DictationEvent): void
      result(result: unknown): void
    }
  }
}

function Fixture() {
  const [target, setTarget] = useState({ displayUrl: '', sourceUrl: '' })
  const [browser] = useState(() => new SideBrowser(
    (url) => setTarget({ displayUrl: url, sourceUrl: url }),
    window.jaz!.browserCommand,
    async (action, signal) => {
      const endpoint = await window.smoke.backend()
      const response = await fetch(`${endpoint}/v1/sessions/browser-fixture/browser`, { method: 'POST', body: JSON.stringify(action), signal })
      if (!response.ok) {
        throw new Error(await response.text())
      }
      return response.json()
    },
    () => {},
  ))
  useEffect(() => {
    const pending = new Map<number, string>()
    let stage = 'opening, profile import and cursor checks'
    const started = performance.now()
    const progress = (next: string) => {
      console.warn(JSON.stringify({ stage: next, elapsed: Math.round(performance.now() - started) }))
      stage = next
    }
    const timeout = setTimeout(() => window.smoke.result({ ok: false, error: 'Browser smoke timed out', stage, pending: [...pending.values()] }), Number(new URLSearchParams(location.search).get('timeout') || 30000))
    const serveBrowser = (socket: WebSocket) => {
      socket.onmessage = async (event) => {
        const request = JSON.parse(event.data)
        pending.set(request.id, request.method + ' ' + String(request.params?.expression ?? '').slice(0, 100))
        try {
          const result = await browser.call(request)
          socket.send(JSON.stringify({ id: request.id, result }))
        } catch (error) {
          socket.send(JSON.stringify({ id: request.id, error: { code: -32000, message: String(error) } }))
        } finally {
          pending.delete(request.id)
        }
      }
      socket.addEventListener('close', () => browser.cancel())
    }
    const run = async () => {
      const evaluate = async (expression: string) => {
        const result = await browser.call({ method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }) as { result: { value: unknown } }
        return result.result.value
      }
      const suite = new URLSearchParams(location.search).get('suite')
      if (suite === 'cloud-thread-history') {
        const timing = await exerciseCloudThreadHistory()
        window.smoke.result({ ok: true, checks: ['Cached switch, resumed SSE, persisted delta and quiet revalidation', 'Cloud icons, status dots and shortcut badges keep their trailing sidebar slots'], ...timing })
        return
      }
      if (suite === 'environment-publish') {
        progress('Cloud environment publishing and New Chat handoff')
        await exerciseEnvironmentPublish()
        await exerciseCloudDesktopExecution()
        window.smoke.result({ ok: true, checks: ['Publish acknowledgement, inline failures, retry, completion refresh and selected New Chat environment', 'Cloud Project stays selected across execution targets, with a per-device folder and worktree'] })
        return
      }
      if (!suite || suite === 'marketplace') {
        progress('Marketplace publisher links and logos')
        await exerciseMarketplace()
        if (suite === 'marketplace') {
          window.smoke.result({ ok: true, checks: ['publisher links and installed-source fallback; logo decoding and failed-image initials'] })
          return
        }
      }
      if (!suite || suite === 'tool-label-reveal') {
        progress('new tool label reveals')
        await exerciseToolLabelReveal()
        if (suite === 'tool-label-reveal') {
          window.smoke.result({ ok: true, checks: ['new tool rows and appended group phrases sweep once, with stable layout, still history, Reduce Motion and Effects off'] })
          return
        }
      }
      if (suite === 'google-passkeys') {
        progress('Google passkey handoff')
        await exerciseGooglePasskeys(browser)
        window.smoke.result({ ok: true, checks: [window.smoke.hybrid
          ? 'Hybrid QR rendering, Bluetooth changes, cancellation, account choice, USB and browser recovery.'
          : 'Google sign-in restarts only on request. macOS exercises USB, platform WebAuthn and cookie import.'] })
        return
      }
      if (suite === 'send-appear') {
        await exerciseSendAppear()
        window.smoke.result({ ok: true, checks: ['regular thread and busy bot delivery, queue controls and persisted messages'] })
        return
      }
      if (suite === 'bot-chat') {
        await exerciseBotChat()
        window.smoke.result({ ok: true, checks: ['real HTTP/SSE bot conversation visibly painted before scroll in development StrictMode; cold/warm history, authorship, stable reader and paging'] })
        return
      }
      if (suite === 'browser-identity') {
        progress('browser identity, annotations and canvas referrers')
        await exerciseAnnotations()
        await exerciseCanvas()
        await exerciseImages(false)
        await browser.call({ method: 'Jaz.open', params: { url: `${location.origin}/target` } })
        await exerciseBrowserIdentity(evaluate)
        window.smoke.result({ ok: true, checks: ['native Chromium identity for app resources, side-browser navigation, fetch, page, worker and client hints; no app referrer or page globals; annotation submission/cancellation without Jaz branding; external canvas links omit referrers'] })
        return
      }
      if (suite === 'word-documents') {
        progress('Word document links and read-only reader')
        await exerciseWordDocuments()
        progress('Open spreadsheet follows the file')
        await exerciseSpreadsheetReload()
        progress('Presentation reader and slide comments')
        await exercisePresentations()
        window.smoke.result({ ok: true, checks: ['Word highlights split runs and a line break in a visible table cell, skips hidden text, matches Unicode case and literal punctuation, relocates within the same frame, clears an absent quote, blocks document HTML and remote content, and downloads the original bytes', 'an open spreadsheet shows the rewritten file in the same grid while the agent works', 'presentation in its own tab with its file actions on the tab menu, navigation, zoom, scoped change requests and live replacement'] })
        return
      }
      if (!suite || suite === 'markdown-documents') {
        progress('Markdown contents navigation and reader controls')
        await exerciseMarkdownDocuments()
        await exerciseMarkdownArtifacts()
        progress('Mermaid rendering, math, streaming, themes and source fallback')
        await exerciseMermaid()
        if (suite === 'markdown-documents') {
          window.smoke.result({ ok: true, checks: ['document cards and title-only reader; scoped authored contents links, duplicate and Unicode headings, stable thread URL; typing saves the edited line over the version read, agent writes show, a refused save asks, source blocks edit as Markdown, tables edit in cells, the slash menu, toolbar and selection menu act, pictures and pasted Markdown land; file actions sit on the tab menu; closing the tab asks before discarding edits, closes the reader and preserves chat; desktop and phone'] })
          return
        }
      }
      if (!suite || suite === 'browser-startup') {
        progress('authenticated desktop browser startup')
        await exerciseBrowserStartup()
        if (suite === 'browser-startup') {
          window.smoke.result({ ok: true, checks: ['authenticated production App startup connects an unvisited browser while the desktop is in the background'] })
          return
        }
      }
      if (!suite || suite === 'repo-status') {
        progress('repo merge status and error recovery')
        await exerciseRepoStatus()
        if (suite === 'repo-status') {
          window.smoke.result({ ok: true, checks: ['branch commits versus actual merge target, local merge versus publication, unknown status and error recovery; desktop and phone'] })
          return
        }
      }
      if (suite === 'layout') {
        progress('browser layout and divider dragging')
        await exerciseBrowserLayout()
        window.smoke.result({ ok: true, checks: ['browser divider dragging, keyboard resizing, retained width and navigation layout'] })
        return
      }
      if (!suite || suite === 'claude-voice') {
        progress('Claude browser authentication, signaling, cancellation and voice settings')
        await exerciseClaudeVoice()
        if (suite === 'claude-voice') {
          window.smoke.result({ ok: true, checks: ['Claude cookie-context HTTP/WebSocket signaling, tool results, host-context isolation, cancellation, hidden broker and desktop/phone provider settings'] })
          return
        }
      }
      if (!suite || suite === 'connection-security') {
        progress('host device administration and saved MCP credentials')
        await exerciseConnectionSecurity(serveBrowser)
        if (suite === 'connection-security') {
          window.smoke.result({ ok: true, checks: ['authenticated Chromium MCP navigation, reading and trusted input; invalid credential rejection; non-secret protocol negotiation', 'device/MCP security and side-browser-only settings at desktop and phone widths'] })
          return
        }
      }
      if (!suite || suite === 'browser-visibility') {
        progress('agent browser panel visibility')
        await exerciseBrowserVisibility()
        if (suite === 'browser-visibility') {
          window.smoke.result({ ok: true, checks: ['agent navigation, reads and scripts reveal their owning browser; background activity reveals on return and preserves the page; canvas conversations keep agent browsing out of sight; a page opens new tabs in its own conversation, beside itself when shown, never in the conversation on screen', 'Command-W after QuickJS heap growth rejects pending and stale commands and allows a fresh browser script'] })
          return
        }
      }
      if (suite === 'bot-panel') {
        progress('bot sidebar tasks, activity, routines and identity')
        await exerciseBotPanel()
        window.smoke.result({ ok: true, checks: ['Activity default; compact inline tasks; live details, worker links, completion refresh; desktop and phone; routines and identity'] })
        return
      }
      if (!suite || suite === 'address-bar') {
        progress('address-bar Enter navigation and searches')
        await exerciseAddressBar()
        if (suite === 'address-bar') {
          window.smoke.result({ ok: true, checks: ['address-bar Enter searches preserve encoded terms and URL inputs, ignore blanks, navigate only the owning webview and never repeat a request a page made itself'] })
          return
        }
      }
      if (suite === 'appearance') {
        progress('browser page backgrounds in light and dark themes')
        await exerciseBrowserAppearance(browser, evaluate)
        window.smoke.result({ ok: true, checks: ['browser canvases follow the page colour scheme in light and dark Jaz themes; explicit page backgrounds remain intact'] })
        return
      }
      if (!suite || suite === 'images') {
        progress('inline images after a file overwrite')
        await exerciseImages(suite === 'images')
        if (suite === 'images') {
          window.smoke.result({ ok: true, checks: ['PNG and SVG links open fitted side-tab previews; Download file keeps the PNG filename and bytes; native folder access is unavailable without a local desktop connection; inline and expanded images retain current contents and stable streaming URLs'] })
          return
        }
      }
      if (new URLSearchParams(location.search).get('suite') === 'welcome') {
        await new Promise((resolve) => setTimeout(resolve, 0))
        await exerciseBotWelcome()
        window.smoke.result({ ok: true, checks: ['bot welcome and starter actions'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'bots-live') {
        await exerciseBotsLive()
        window.smoke.result({ ok: true, checks: ['live bot state, worker questions, short runs, completion cheers, reconnect and idle requests'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'linkedin') {
        progress('blocked LinkedIn homepage recovery')
        await exerciseLinkedInNavigation(browser, evaluate)
        window.smoke.result({ ok: true, checks: ['blocked LinkedIn homepages reach sign-in; successful pages, other paths/sites and background requests retain their responses'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'session-config') {
        progress('session settings and canvas side panel')
        await exerciseSessionConfig()
        window.smoke.result({ ok: true, checks: ['existing composer setting changes across menu closure; canonical canvas presentation in ordinary threads, context cleanup, unchanged main canvas layout and a single board; Canvas panel controls, real browser navigation, retained board and close/reopen'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'model-picker') {
        await exerciseModelPicker()
        window.smoke.result({ ok: true, checks: ['Stable five-row model list, keyboard scrolling, Codex and Claude selection, reasoning, focus, dragging, provider settings and persistence'] })
        return
      }
      if (suite === 'browser-close') {
        progress('Command-W from browser and host')
        await exerciseSidePanelTabs(true)
        window.smoke.result({ ok: true, checks: ['Command-W closes the active webview, closes file tabs, retains an empty panel until the next press and respects modal dialogs and Command-Shift-W'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'side-panel') {
        progress('side panel tabs and retained resources')
        await exerciseSidePanelTabs()
        window.smoke.result({ ok: true, checks: ['side panel and Overview shortcut visibility; compact tabs, browser retention, terminal, side chat, mobile layout, per-chat restoration and browsers surviving a backend reconnect'] })
        return
      }
      if (new URLSearchParams(location.search).get('suite') === 'plugin-views') {
        progress('saved plugin views')
        await exercisePluginViews()
        window.smoke.result({ ok: true, checks: ['overview polling refreshes the mounted iframe and preserves selection and dismissed tabs', 'denied views remove the iframe', 'saved views and file state survive thread navigation'] })
        return
      }
      if (suite !== 'app-navigation') {
        progress('canvas resizing, scrolling and viewer controls')
        await exerciseCanvas()
        progress('canvas formatting, drawing, layout and item tools')
        await exerciseCanvasFormat()
        progress('canvas pages, persistence and item navigation')
        await exerciseCanvasPages()
        if (suite === 'canvas') {
          window.smoke.result({ ok: true, checks: ['canvas pages clear the titlebar; right-click, keyboard and touch page actions, rename/delete persistence, last-page protection and page-target isolation; page creation, user/agent renaming, legacy persistence, isolated selection/viewports and page/item links; pinch and pan over content; notes, documents and sandboxed cards fit without scrollbars; text and documents take the height of their content within the room reserved; corners and edges resize at multiple zoom levels; filenames, Focus and Escape remain accessible; text sizes, colours, shapes, tables and connectors render and their toolbars, formatted typing, checklists, cell editing and dock tools save; alignment, grouping, locking, stacking, style copying, pen, highlighter, eraser, stickers, timer and comments work; cards keep saved data; pasted and dropped pictures upload onto the board; placed items and the measured layout report reach the agent'] })
          return
        }
      }
      if (!suite || suite === 'app-navigation') {
        progress('app page navigation across Jaz history')
        await exerciseAppNavigation()
        if (suite === 'app-navigation') {
          window.smoke.result({ ok: true, checks: ['sandboxed app page history, cross-app Back/Forward, remembered pages, tool-target entry, repeated opens, query restoration, focused keyboard shortcuts, threads started only by the app in use, titlebar New chat except Bots; trusted Chat/Bots rail clicks expand collapsed sidebars, keep open sidebars open and return to the last chat, including an already selected Bots tab; app navigation keeps the sidebar hidden'] })
          return
        }
      }
      progress('qualified plugin skill completion and rendering')
      await exerciseComposerSkills()
      progress('composer submission across chat navigation')
      await exerciseComposerSend()
      progress('bot chat composer rows as the draft wraps')
      await exerciseComposerWrap()
      progress('predicted prompt in an empty idle composer')
      await exerciseComposerSuggestion()
      progress('send menu offers Send now and Queue while a turn runs')
      await exerciseComposerSendMenu()
      progress('tooltips in place of native titles')
      await exerciseTooltips()
      progress('folder drops into the composer')
      await exerciseFolderDrop()
      progress('many attachments behind a +N control')
      await exerciseComposerAttachments()
      progress('bot chat history window')
      await exerciseChatHistory()
      progress('a bot chat opening with its hello')
      await exerciseBotWelcome()
      progress('a bot side panel: activity, routines and identity files')
      await exerciseBotPanel()
      progress('routine waiting reasons in the list and details')
      await exerciseLoops()
      progress('live bot faces: idle motion, moods, one-off moves and effects off')
      await exerciseBotFaces()
      progress('connect card sign-in from chat')
      await exerciseConnectCard()
      if (new URLSearchParams(location.search).get('suite') === 'composer') {
        window.smoke.result({ ok: true, checks: ['accepted sends stay cleared across navigation; rejected messages can be retried and drafts stay intact; a wrapping bot chat draft spans the composer above its buttons; an empty idle thread or bot chat composer offers the predicted prompt, Tab writes it and a draft or running turn hides it; while a turn runs, hovering send offers Send now and Queue, the menu stays open on the way to it, press-and-hold opens it on touch and each row reaches its handler; Enter sends and Command-Enter queues, and holding Command turns the send button into Queue; finishing dictation with send queues from the same menu and Command-hold, and sends a queued transcript that arrives after the turn has ended; titled controls show the app tooltip with their shortcut, at once after the first, and get their title back; Stop cancels immediately; dropped folders mention their local path or attach a ZIP on remote backends; nine attachments show four previews and a +N control without growing the composer, its menu flags failed and uploading files and removes any of them, and every remaining file sends; bot chats render a recent window and page earlier history on scroll; a bot chat opens with a hello that a new bot types first, starters send and leave once the person speaks; a bot panel lists what runs now and what the bot did by day, runs, pauses and deletes routines from their modal, and saves AGENTS.md and MEMORY.md only when edited and never over a newer write by the bot; live bot faces move, act out each change of mood once and hold still with effects off or off screen; connect cards start OAuth from chat and show the new account'] })
        return
      }
      progress('Tab-only focus rings')
      await exerciseKeyboardFocus()
      progress('model picker efforts, animation, focus and persistence')
      await exerciseModelPicker()
      progress('existing composer setting changes across menu closure')
      await exerciseSessionConfig()
      progress('readable button text in every colour theme')
      await exerciseAccentText()
      progress('cancellation while opening the browser panel')
      let finishOpening!: () => void
      const opening = new Promise<void>((resolve) => {
        finishOpening = resolve
      })
      const unexpected = () => {
        throw new Error('This script should not access a page')
      }
      const waitingBrowser = new SideBrowser(unexpected, unexpected, unexpected, () => opening)
      try {
        const pending = waitingBrowser.call({ method: 'Jaz.run', params: { code: 'const cancelledBinding = 41' } })
          .then(() => 'completed', (error: Error) => error.message)
        waitingBrowser.cancel()
        finishOpening()
        if (await pending !== 'Side browser changed during the action') {
          throw new Error('A command waiting for the browser panel did not cancel')
        }
        const recovered = await waitingBrowser.call({ method: 'Jaz.run', params: { code: 'nodeRepl.write(typeof cancelledBinding)' } }) as { text: string }
        if (!recovered.text.endsWith('undefined')) {
          throw new Error('A cancelled command ran after the browser panel opened')
        }
      } finally {
        waitingBrowser.dispose()
      }
      progress('browser layout, navigation collapse and resize grip')
      await exerciseBrowserLayout()
      progress('side panel tabs and retained resources')
      await exerciseSidePanelTabs()
      progress('background browser lifecycle')
      await exerciseBrowserLifecycle(await window.smoke.backend(), (next) => {
        progress(next)
      })
      progress('annotation after renderer updates and composer delivery')
      await exerciseAnnotations()
      progress('opening, profile import and cursor checks')
      await browser.call({ method: 'Jaz.open', params: { url: `${location.origin}/target` } })
      progress('browser identity')
      await exerciseBrowserIdentity(evaluate)
      progress('blocked LinkedIn homepage recovery')
      await exerciseLinkedInNavigation(browser, evaluate)
      await browser.call({ method: 'Jaz.open', params: { url: `${location.origin}/target` } })
      progress('local preview URLs and external links')
      await exercisePreviewLinks(browser, evaluate)
      progress('profile import')
      await exerciseProfileImport(browser)
      progress('password saving, filling and origin isolation')
      await exercisePasswords(browser)
      progress('cursor ordering and cancellation')
      const point = await evaluate(`(() => {
        const r = document.querySelector('button').getBoundingClientRect()
        return {x:r.x+r.width/2,y:r.y+r.height/2}
      })()`) as { x: number; y: number }
      const movement = browser.call({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', ...point } })
      const beforeArrival = await evaluate('document.querySelector("button").matches(":hover")')
      if (beforeArrival) {
        throw new Error('Mouse input arrived before the cursor')
      }
      await movement
      await browser.call({ method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', ...point, button: 'left', clickCount: 1 } })
      await browser.call({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 } })
      const clicked = await evaluate('window.clicks === 1 && window.trusted && document.querySelector("button").matches(":hover")')
      if (!clicked) {
        throw new Error('Expected one trusted click with hover')
      }
      progress('agent typing stays in the page while the composer keeps focus')
      const draft = document.createElement('textarea')
      draft.value = 'my draft'
      document.body.append(draft)
      draft.focus()
      await evaluate(`document.body.prepend(Object.assign(document.createElement('input'), { id: 'agent-input' }))
document.querySelector('#agent-input').focus()`)
      await browser.call({ method: 'Input.insertText', params: { text: 'agent' } })
      for (const type of ['keyDown', 'keyUp']) {
        await browser.call({ method: 'Input.dispatchKeyEvent', params: { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 } })
      }
      const typed = await evaluate(`document.querySelector('#agent-input').value`)
      if (typed !== 'agen' || draft.value !== 'my draft' || document.activeElement !== draft) {
        throw new Error(`Agent keyboard input left the page: page ${JSON.stringify(typed)}, composer ${JSON.stringify(draft.value)}, composer focused ${document.activeElement === draft}`)
      }
      draft.remove()
      await evaluate(`document.querySelector('#agent-input').remove()`)
      await window.smoke.capture()
      const script = await browser.call({ method: 'Jaz.run', params: { code: 'const smokeCount = 7\nnodeRepl.write(smokeCount)' } }) as { text: string }
      if (!script.text.includes('7')) {
        throw new Error('Browser JavaScript runtime did not run in Electron')
      }
      const cursor = document.querySelector<HTMLElement>('[data-browser-agent-cursor]')!
      const cursorPoint = () => {
        const matrix = new DOMMatrixReadOnly(cursor.style.transform)
        return [matrix.m41, matrix.m42].join(',')
      }
      const initialCursor = cursorPoint()
      await browser.call({ method: 'Jaz.run', params: { code: `const rawCdp = tab.cdp
await rawCdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:20,y:20,buttons:0})` } })
      if (await evaluate('document.querySelector("button").matches(":hover")') || cursorPoint() !== initialCursor) {
        throw new Error('Direct CDP must change page hover while leaving the overlay in place')
      }
      await browser.call({ method: 'Jaz.run', params: { code: `await rawCdp.send('Input.dispatchMouseEvent', ${JSON.stringify({ type: 'mouseMoved', ...point, buttons: 0 })})` } })
      if (!await evaluate('document.querySelector("button").matches(":hover")') || cursorPoint() !== initialCursor) {
        throw new Error('Persistent CDP binding did not hover the page independently')
      }
      progress('raw CDP cancellation')
      const pendingRaw = browser.call({ method: 'Jaz.run', params: { code: `await rawCdp.send('Runtime.evaluate', {
expression:'new Promise(resolve => { window.finishRaw = resolve })',
awaitPromise:true
})` } })
      await evaluate(`new Promise(resolve => {
        const check = () => window.finishRaw ? resolve(true) : requestAnimationFrame(check)
        check()
      })`)
      browser.cancel()
      let rawCancelled = false
      try {
        await pendingRaw
      } catch {
        rawCancelled = true
      }
      await evaluate('window.finishRaw()')
      if (!rawCancelled) {
        throw new Error('A pending raw CDP script did not cancel')
      }
      progress('preview navigation cancellation')
      const originalURL = await evaluate('location.href')
      const preparingNavigation = browser.call({ method: 'Jaz.open', params: { url: `${location.origin}/cancelled-navigation` } })
      await fetch('/wait-for-proxy')
      browser.cancel()
      await fetch('/release-proxy')
      let navigationCancelled = false
      try {
        await preparingNavigation
      } catch {
        navigationCancelled = true
      }
      if (!navigationCancelled || await evaluate('location.href') !== originalURL) {
        throw new Error('Cancelled navigation continued after its preview proxy resolved')
      }
      progress('cursor cancellation and ownership')
      const cancelled = browser.call({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 20, y: 20 } })
      browser.cancel()
      let rejected = false
      try {
        await cancelled
      } catch {
        rejected = true
      }
      if (!rejected) {
        throw new Error('Cancelled cursor movement reached Chromium')
      }
      const tab = await browser.call({ method: 'Jaz.tab' }) as { id: string }
      let foreignRejected = false
      try {
        await window.jaz!.browserCommand({ webContentsId: Number(tab.id) - 1, method: 'Runtime.evaluate', params: { expression: '1' } })
      } catch {
        foreignRejected = true
      }
      if (!foreignRejected) {
        throw new Error('Browser command escaped its webview')
      }
      let foreignFrameRejected = false
      try {
        await window.jaz!.browserCommand({ webContentsId: Number(tab.id), method: 'Accessibility.getFullAXTree', sessionId: 'foreign-debugger-session' })
      } catch {
        foreignFrameRejected = true
      }
      if (!foreignFrameRejected) {
        throw new Error('Browser command accepted an unowned debugger session')
      }
      const backend = await window.smoke.backend()
      progress('MCP and accessibility')
      setApiAuthToken(apiBaseUrl(), 'browser-smoke-credential')
      const socket = new WebSocket(`${backend.replace('http:', 'ws:')}/v1/sessions/browser-fixture/browser`, apiWebSocketProtocols())
      serveBrowser(socket)
      await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = reject
      })
      await browser.call({ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 20, y: 20 } })
      const beforeZeroScroll = cursorPoint()
      await browser.call({ method: 'Jaz.run', params: { code: `const targets = await tab.find('Run this step')
const targetRef = targets.elements.find(element => element.role === 'button').ref
await tab.scroll('down', 0, targetRef)` } })
      if (cursorPoint() === beforeZeroScroll || !await evaluate('scrollY === 0 && window.clicks === 1 && document.querySelector("button").matches(":hover")')) {
        throw new Error('Zero scroll must animate and hover without scrolling or clicking')
      }
      const exercise = await fetch(`${backend}/exercise?url=${encodeURIComponent(`${location.origin}/target?mcp=1`)}`)
      if (!exercise.ok) {
        throw new Error(await exercise.text())
      }
      const accessibility = await fetch(`${backend}/exercise-accessibility?url=${encodeURIComponent(`${location.origin}/accessibility`)}`)
      if (!accessibility.ok) {
        throw new Error(await accessibility.text())
      }
      progress('native Codex MCP compatibility')
      const codex = await fetch(`${backend}/exercise-codex?url=${encodeURIComponent(`${location.origin}/target?codex=1`)}`)
      if (!codex.ok) {
        throw new Error(await codex.text())
      }
      progress('browser page backgrounds in light and dark themes')
      await exerciseBrowserAppearance(browser, evaluate)
      await window.smoke.capture()
      socket.close()
      browser.dispose()
      if (!suite) {
        progress('Cloud environment publishing and New Chat handoff')
        await exerciseEnvironmentPublish()
        await exerciseCloudDesktopExecution()
      }
      window.smoke.result({ ok: true, checks: [
          'side panel tabs: files, multiple browsers, side-chat drafts, persistent terminal, keyboard and mobile controls',
          'Overview and tabs are exclusive; independent browser tabs preserve agent control and reopen after close','new-tab links stay in Jaz without replacing preview; popup callbacks and session are preserved', 'annotation survives renderer updates and reaches the composer; cancellation cleans up', 'browser opening collapses navigation, wider defaults, pointer and keyboard resizing', 'HTTPS password save/update/fill/delete, encrypted reload, consent and origin isolation', 'Chromium AX hierarchy, diffs, hidden-frame exclusion and root-index scrolling', 'trusted AX clicks on wrapped text, closed shadows and nested frames', 'hit-tested coordinates and obscured-target rejection', 'nested debugger sessions survive document replacement', 'native Chromium identity across first navigation, fetch, page, worker and client hints', 'cursor arrival precedes input', 'trusted click and hover', 'agent typing reaches the page while the composer keeps focus and its draft', 'persistent direct CDP without overlay movement', 'zero scroll animates and hovers without scrolling', 'animated and raw-command cancellation', 'cancellation during preview URL resolution', 'webview ownership', 'MCP script through Go and Electron with verified page result', 'profile import rejects untrusted callers', 'encrypted cookies and passwords import with type selection and existing-login preservation', 'browser menu, profile selection, partial import retry, themes and narrow layout'] })
    }
    void run().catch((error) => window.smoke.result({ ok: false, error: error.message, stack: error.stack, stage, pending: [...pending.values()] })).finally(() => clearTimeout(timeout))
  }, [browser])
  return <><div id="profile-settings" className="absolute left-4 top-4"><BrowserProfileImport /></div><div className="h-full" style={{ width: PREVIEW_PANEL_WIDTH }}><PreviewPanel target={target} onTargetChange={setTarget} onClose={() => {}} browserControl={browser} /></div></>
}

async function verifyInlineWidgets(expected: 'web' | 'electron') {
  if (clientRuntime.kind !== expected) throw new Error('Wrong client runtime for inline widget smoke')
  setApiBaseUrl(window.location.origin)
  await exerciseBotArtifactDelivery(false)
  await exerciseBotArtifactDelivery()
  window.smoke.result({ ok: true, checks: ['Regular thread and bot chat widgets render inline on ' + expected, 'Reloaded bot artifact card reopens its app once'] })
}

const suite = new URLSearchParams(location.search).get('suite')
if (suite === 'inline-widget' || suite === 'inline-widget-web') {
  void verifyInlineWidgets(suite === 'inline-widget-web' ? 'web' : 'electron').catch((error) => {
    window.smoke.result({ ok: false, error: error.message, stack: error.stack })
  })
} else {
  createRoot(document.getElementById('root')!).render(<Fixture />)
}
