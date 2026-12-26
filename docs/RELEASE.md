# Releasing Jaz

Bump the version, update [`RELEASE-NOTES.md`](../frontend/RELEASE-NOTES.md), commit both and push the matching `v` tag. That triggers
[`Release`](../.github/workflows/release-desktop.yml), which creates a draft,
builds and uploads all artifacts, then publishes it as the latest release
only after every build succeeds. The previous complete release stays available
to updaters while the new build runs.

The tag must equal `frontend/package.json` version with a `v` prefix
(`0.0.11` → `v0.0.11`), or the build fails.

The `- ` bullets in `RELEASE-NOTES.md` are also built into the app, which lists
them under What’s new after the update. Each bullet is one line of plain text
written for the people using Jaz:

- Give a line only to a real feature or an improvement users actually feel,
  never to minor UI polish such as a new download UI.
- Describe what users notice, never the commits behind it.
- Fold everything else into one last bullet: `Bug fixes and UI improvements.`

A page of Settings written as `Settings > Appearance` opens that page when
clicked.

```sh
# Bump frontend/package.json and update frontend/RELEASE-NOTES.md first.
git add frontend/package.json frontend/RELEASE-NOTES.md
git commit -m "Release v0.0.11" -- frontend/package.json frontend/RELEASE-NOTES.md
git push origin main

# Start the release build from that exact commit.
git tag v0.0.11
git push origin v0.0.11

# Watch the build.
gh run watch "$(gh run list --workflow=release-desktop.yml -L1 --json databaseId -q '.[0].databaseId')"
```

Before creating a draft, CI verifies all seven managed ACP adapters on all six
targets. After an adapter release, pin its published archives in
[`acp-adapter-assets.json`](../.github/acp-adapter-assets.json), run
`node .github/scripts/create-acp-adapters-manifest.mjs` and commit both files.

Each desktop build runs on its target architecture. The workflow uploads
blockmaps alongside Mac DMGs and ZIPs and Windows installers. AppImages
contain their own blockmaps.

| Desktop | x64 and arm64 artifacts | Updater metadata |
| --- | --- | --- |
| macOS | Developer ID signed and notarized app in DMG and ZIP. Only arm64 uses the optional Hybrid Electron build. | Merged `latest-mac.yml` |
| Windows | Architecture-specific NSIS installer and ZIP | Merged `latest.yml` |
| Linux | AppImage and DEB with `jaz://` handlers | `latest-linux.yml` and `latest-linux-arm64.yml` |

Set both `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` secrets to sign Windows
builds. CI verifies the installer, app and backend signatures. Set the repository
variable `JAZ_REQUIRE_WINDOWS_SIGNING=true` to block unsigned releases.
A missing secret in a configured pair fails the build. With both secrets
absent and signing optional, CI warns and builds unsigned.

The draft also includes Linux/macOS `jaz-backend-<os>-<arch>.tar.gz` and
matching `.sha256` files. Retry failed jobs with `gh run rerun <run-id> --failed`.
Uploads replace their earlier assets.
Never publish the draft manually before its builds finish.

Standalone backend release assets are built with version metadata. After
installing one, `/opt/jaz/bin/jaz --version` should print the release tag.

Desktop telemetry is enabled only when the release build receives
`POSTHOG_PROJECT_TOKEN` as a repository variable or secret. The token is a
public PostHog project token. The capture host is hardcoded to
`https://us.i.posthog.com`.
