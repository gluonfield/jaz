# jaz desktop

Electron desktop app for the jaz backend. React + TypeScript + TanStack Router (file-based SPA) + TanStack Query + Tailwind v4, built with electron-vite. Bun is the package manager and script runner; the Electron main process runs on Electron's bundled Node. The macOS app requires macOS 13 or later.

## Run

```bash
# 1. backend (from ../backend) — or skip this and click "Start locally"
#    on the launch screen, which runs it for you
go run ./cmd/jaz

# 2. desktop app
bun install
bun run dev
```

Point the app at a different backend with `JAZ_API_URL` (an explicit value
beats the URL remembered from the last session):

```bash
JAZ_API_URL=http://127.0.0.1:18080 bun run dev
```

Remote backend setup and the planned connected-device approval model are in
[`../docs/remote-backend.md`](../docs/remote-backend.md).

## Scripts

- `bun run dev` — renderer HMR on port 5180 and automatic reloads for preload changes. Restart manually after active turns finish to pick up main-process changes. An automatic restart would stop the backend that Electron launched.
- `bun run build` — distributable: compiles the Go backend, bundles, and packages the desktop app into `dist/` via electron-builder (alias of `build:app`; macOS notarizes when Apple credentials are in the env)
- `bun run build:bundle` — native helpers and electron-vite production bundle into `out/`
- `bun run build:native` — compile the macOS speech helper into `resources/bin/` and the notch helper into `resources/macos/` (requires Xcode 26+; no-op on other platforms)
- `bun run test:dictation` — verify native audio conversion and background callback isolation on macOS
- `bun run typecheck` — renderer + main/preload TypeScript

## Appearance defaults

Edit [`src/renderer/public/jaz-defaults.js`](src/renderer/public/jaz-defaults.js)
to set theme and UI defaults for a build. For a deployed web client, replace
`jaz-defaults.js` beside `index.html` and reload; rebuilding is unnecessary.

```js
window.__JAZ_DEFAULTS__ = {
  theme: 'system',
  homeWordmark: 'https://example.com/logo.svg',
  invertHomeLogoInLightMode: true,
}
```

`homeWordmark` is the config key for **Logo Name or URL** in Settings → Appearance.
Use a name for dithered text, or an HTTP(S) image URL. Names are limited to 64
Unicode characters; image URLs retain their full length. Blank values and failed
image loads display “jaz”. `invertHomeLogoInLightMode` defaults to `false`; enable
it for white image logos that need to darken in light mode.

Saved user settings take precedence over these defaults, including an explicitly
blank logo name or disabled inversion. The config file lists the other theme,
font, layout and composer options.

## Dictation

The composer microphone uses Apple's on-device `SpeechAnalyzer` on macOS 26+
and supported hardware/languages. The first use requests microphone access and
may download a system-managed speech model. Audio stays on the client Mac,
including when the Jaz backend runs remotely.

Stop (or Enter in the editor) inserts the final transcript at the selection;
the arrow finishes and sends or queues it. Cancel or Escape discards it.
Interim text remains a preview, so cancellation and errors preserve the draft.

`src/shared/dictation.ts` defines the OS-independent desktop contract;
`src/main/dictation.ts` owns IPC and session ownership, and
`native/dictation/main.swift` implements the macOS adapter. Windows/Linux
adapters are not implemented. Web clients omit the button; unsupported desktop
clients disable it with an explanation. The existing voice-conversation mode
remains separate.

To check native recognition without opening the microphone:

```bash
bun run build:native
resources/bin/jaz-dictation --check --locale en-GB
resources/bin/jaz-dictation --file /path/to/audio.aiff --locale en-GB
```

The macOS release job builds on macOS 26, bundles the helper, and includes it
in code signing with the microphone entitlement.

## Release

GitHub Actions builds signed macOS desktop artifacts, Windows desktop artifacts,
and standalone Linux backend binaries when a GitHub Release is published in
`gluonfield/jaz`. The release workflow attaches the desktop installers/update
metadata and backend tarballs to that release. Add these repository secrets:

- `APPLE_CERTIFICATE_P12_BASE64`
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_API_KEY_P8_BASE64`

Add these repository variables:

- `APPLE_TEAM_ID`
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`
- `POSTHOG_PROJECT_TOKEN` (or repository secret; enables privacy-preserving desktop telemetry)

The release tag must match `frontend/package.json`, for example `v0.0.2`.

For local telemetry builds, set `POSTHOG_PROJECT_TOKEN` in the environment or
in `.env.local`; `VITE_POSTHOG_TOKEN` is still accepted for Vite-only setups.

## Layout

- `src/main/` — Electron main process (window, titlebar style)
- `src/preload/` — context bridge; exposes `window.jaz.apiBaseUrl`
- `src/renderer/src/routes/` — file-based routes (`__root` shell, `/`, `/agent`, `/sessions`, `/sessions/$sessionId`)
- `src/renderer/src/lib/api/` — typed client for the Go REST + SSE API
- `src/renderer/src/styles/globals.css` — design tokens

## Notes

- `routeTree.gen.ts` is generated by the TanStack Router vite plugin; don't edit it.
- Agent files (AGENTS.md, SOUL.md) are read and written through the backend (`/v1/agent/files`), never the local filesystem.
- Session events stream over SSE (`EventSource`); the backend names its frames (`event: <type>`), so new event types must be registered in `lib/api/sse.ts`.
- `bun install` installs the Electron binary. To install it explicitly, run `bunx --no-install install-electron`.
- The KaTeX override keeps Markdown rendering and its CSS on the same patched version while `rehype-katex` and `micromark-extension-math` still require 0.16.
