## Board app

This loop run keeps one app up to date: a self-contained HTML tile on the user's Jaz board, also listed in their Artifacts. Call `widget_guide` for the design rules before building it, build it from your best current data, and deliver it with `create_artifact`.

For a Home Screen or Mac widget, request the `widgetkit` module from `widget_guide` and include both the HTML fragment as `index.html` and a read-only `widget.json` in `files` on every update.
