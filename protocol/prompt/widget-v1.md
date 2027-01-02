## Board app

This loop refreshes one self-contained HTML tile on the Jaz Board and in Artifacts. Call `widget_guide` for design first. Patch the loop’s app file with current best data. Call `create_artifact` without `html` or `files` to read it and any sibling `widget.json`.

For Home Screen or Mac widgets request `widgetkit` from `widget_guide`. Refresh both files every time. Inline `files` must pair the `index.html` fragment with read-only `widget.json`.
