import { expect, test } from 'bun:test'
import { isHiddenToolName, isWidgetToolName } from './toolVisibility.ts'

test('widget calls render inline and guide calls stay hidden under their current names and the names saved transcripts used', () => {
  for (const name of ['show_widget', 'mcp_jaztools_show_widget', 'show_artifact', 'visualise_show_widget']) {
    expect(isWidgetToolName(name)).toBe(true)
  }
  for (const name of ['widget_guide', 'mcp_jaztools_widget_guide', 'artifact_guide', 'visualise_read_me']) {
    expect(isHiddenToolName(name)).toBe(true)
  }
  for (const name of ['create_artifact', 'widget_guide', 'show_map']) {
    expect(isWidgetToolName(name)).toBe(false)
  }
})
