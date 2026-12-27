---
name: web-artifacts-builder
description: Build a self-contained Jaz artifact with React, TypeScript, Tailwind CSS and shadcn/ui. Use for pages with state, routing or many components. Simple HTML pages can go straight to create_artifact.
license: Apache-2.0 (LICENSE.txt)
---

# Web Artifacts Builder

Adapted for Jaz Local and Cloud. Build in the thread's writable workspace with Bash, Node.js 18+ and npm. The starter needs access to the npm registry. Keep the installed skill read-only.

## Start a project

Set `scripts` to the absolute path of the `scripts` directory beside this `SKILL.md`. In the Jaz Cloud sandbox use `/usr/local/share/jaz/skills/web-artifacts-builder/scripts`. Run both scripts with Bash. Start in the workspace root with a new directory name using lowercase letters, digits and hyphens.

```bash
bash "$scripts/init-artifact.sh" dashboard
cd dashboard
```

## Build the page

Set the title in `index.html` and replace `src/App.tsx`. Import the bundled components from `@/components/ui/`, for example `import { Button } from "@/components/ui/button"`. Use [shadcn/ui](https://ui.shadcn.com/docs/components) and Tailwind where they help.

- Fit both the narrow side panel and a wide window. Give reading content a maximum width and side padding. Collapse grids on narrow screens.
- Use the project's visual language and Jaz theme variables such as `var(--color-text-primary)` and `var(--color-background-primary)`. Avoid centring every section, repeating identical rounded cards or defaulting to purple gradients.
- Import assets from `src` so Vite can inline them. Avoid public-folder URLs, local server requests and filesystem paths. Use in-memory or hash routing.

## Bundle and deliver

Run the second script from the project directory, with the same absolute `scripts` path.

```bash
bash "$scripts/bundle-artifact.sh"
```

Check that `bundle.html` contains the scripts, styles and assets the page needs. Test key interactions and narrow layouts with the available preview tools.

Call `create_artifact` with the workspace-relative bundle path in both `paths` and `entry`. For the dashboard example, use the following arguments.

```json
{"title":"Dashboard","paths":["dashboard/bundle.html"],"entry":"dashboard/bundle.html"}
```

If the tool cannot read that workspace, pass the complete bundled HTML in `html` instead of `paths` and `entry`. Declare only the capabilities the page uses. For edits, pass the existing `app_id` as `target_app_id`. The artifact card is the delivery. Do not repeat it as a widget or file link.
