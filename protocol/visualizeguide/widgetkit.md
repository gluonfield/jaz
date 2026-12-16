# Native Jaz Artifact Widgets

Use `create_artifact` with a title and a `files` object. Its two keys are `index.html` (the usable app) and `widget.json` (the JSON layout encoded once as a string). Reuse `target_app_id` on updates and include both files each time. A board loop uses a fragment for index.html and a read-only layout without fields or tools. An HTML-only update removes the native widget.

For example, declare `capabilities:["storage:personal"]` for this widget.json.

```json
{
  "format": "jaz-widget/2",
  "fields": {"minutes": {"kind": "counter", "initial": 30, "max": 60, "step": 5}},
  "small": {
    "type": "vstack",
    "spacing": 6,
    "children": [
      {"type": "text", "text": "Focus", "style": "headline"},
      {"type": "metric", "field": "minutes", "unit": "min", "privacySensitive": true},
      {"type": "progress", "field": "minutes", "goal": 60, "privacySensitive": true},
      {"type": "button", "text": "+5 min", "action": "increment", "field": "minutes"}
    ]
  }
}
```

## Layout

Supply one `small` root node. Add `medium` and `large` roots for more detail. Each size falls back to the next smaller layout. Prefer one glanceable fact and one action on small. Keep labels short for Dynamic Type. Mark each private value, chart, label or whole group with `privacySensitive:true`.

Every node has a `type`. Use only these properties in addition to type and optional privacySensitive.

- `vstack`, `hstack`, `list` take `children` (1–8 nodes) and optional `spacing` (0–16).
- `text` takes `text` (1–120 characters) and optional `style` of title, headline, body or caption.
- `metric` takes `value` or a counter or cycle `field`. Optional `unit` is up to 12 characters. Cycles show the selected choice.
- `progress` takes `value` or a counter `field` and a positive `goal`.
- `chart` (bars) and `sparkline` (line) take `values`, 2–30 samples in order.
- `symbol` takes an SF Symbol `name` of up to 64 lowercase letters, digits and separating periods. `spacer` and `divider` take no extra properties.
- `checkbox` and `toggle` take `text` and a toggle `field`. `button` takes `text` and `action`. Use increment or decrement with a counter field, cycle with a cycle field, or open or review without a field. Keep control text within 48 characters.

Use UTF-8 JSON up to 16 KiB, at most 32 nodes and 6 levels per size, integers 0–999999, no duplicate keys, nulls, empty or padded strings, scripts, URLs or expressions.

## Personal state and review

For bindings declare `storage:personal` and up to 16 entries in `fields`. IDs match `[a-z][a-z0-9_]{0,31}`. Set `kind` and integer `initial` on each. A counter requires positive `max` and allows positive `step` (default 1). A toggle is 0 or 1. A cycle indexes 2–8 unique `choices` of up to 24 characters from zero.

The app reads `await window.jaz.storage.get("widget.state")`. Parse `entry.value` as JSON and use initial values for missing fields. Write the updated integer map with `window.jaz.storage.set("widget.state", state, {expectedRevision: entry?.revision ?? 0})`. On conflict reread it. Reset with an empty object.

Open launches this app. Review requires root `tool` with an exact approved name in `allowed_tools` and capability `tools:call`. Jaz asks the user to review the zero-argument call in the app. A widget cannot run tools itself.

Tell the user to choose **Widget → Make available to widgets** in the iPhone app, then add **Jaz → Artifact** and select the saved artifact.
