import { expect, test } from 'bun:test'
import { isHiddenToolName, isWidgetToolName } from '@/lib/toolVisibility'

test('widget calls render inline and guide calls stay hidden under their current names and the names saved transcripts used', () => {
  for (const name of ['show_widget', 'mcp_jaztools_show_widget', 'show_artifact', 'visualise_show_widget', 'visualize_show_widget', 'visualize:show_widget', 'mcp__jaztools__show_widget', 'mcp.jaztools.show_widget']) {
    expect(isWidgetToolName(name)).toBe(true)
  }
  for (const name of ['widget_guide', 'mcp_jaztools_widget_guide', 'artifact_guide', 'visualise_read_me', 'visualize:read_me', 'mcp__jaztools__widget_guide']) {
    expect(isHiddenToolName(name)).toBe(true)
  }
  for (const name of ['create_artifact', 'widget_guide', 'show_map']) {
    expect(isWidgetToolName(name)).toBe(false)
  }
})
