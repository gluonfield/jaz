// Each list ends with the names the tool had in transcripts saved before its renames.
const named = (name: string | undefined, tools: string[]) =>
  !!name && tools.some((tool) => name === tool || name === `mcp_jaztools_${tool}`)

export const isWidgetToolName = (name?: string) => named(name, ['show_widget', 'show_artifact', 'visualise_show_widget'])

export const isHiddenToolName = (name?: string) => named(name, ['widget_guide', 'artifact_guide', 'visualise_read_me'])
