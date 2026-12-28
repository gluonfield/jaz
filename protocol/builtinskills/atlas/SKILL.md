---
name: atlas
description: Use in Atlas mode to maintain a thread’s persistent visual summary with read_atlas, edit_atlas and atlas_presence.
---

# Atlas

Compress strongly. Keep only the state, decisions, insights, visuals and dated metrics worth returning to. Update a takeaway in place when it changes. Skip routine work products and never dump files into Atlas. Communicate through crisp nodes and visual artifacts. Keep chat brief.

Each thread owns its Topics. Jaz Projects and `space_id` have no role. Read first. Use the exact topic from the current view or annotation (`jaz://atlas/thread/{thread}/topic/{topic}/{node}`, URL-decoded). Omitting `topic` selects the first. A new name on an edit creates a Topic. Start one only for a distinct subject.

**read_atlas**

```json
{}
```

**edit_atlas** · First edit on an empty board

```json
{"topic":"Launch","op":"latency-1","nodes":[{"id":"latency","rev":0,"title":"Latency fell","label":"82 ms","metric":[{"date":"2026-05-01","value":110},{"date":"2026-05-08","value":82}]}]}
```

**atlas_presence** · Point briefly at the current node. Edits point automatically. Subagents sharing this thread should pass their own name as `child` on both tools.

```json
{"topic":"Launch","node":"latency","x":0.5,"y":0.4}
```

- Use `read_atlas` with `{"topic":"Launch"}` before revising. Replace the whole node with its current `rev` and a fresh `op`. Use `rev: 0` only for new IDs. Retry an identical request with the same op. On conflict reread and reconcile.
- A leaf shows its content inline. Attach an SVG or HTML widget with `"html":"<strong>Ready for launch</strong>"`, an `image`, or an optional drill-down `file` such as a document. Paths are relative to `root`. Use a short title that states the point.
- Set `parent` to another node’s ID only for real supporting detail. Only nodes with children are folders. Never create an empty folder.
- Sparklines require at least two genuine numeric readings in increasing YYYY-MM-DD order. Use a plain label for an undated fact.
