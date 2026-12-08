import type { ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'

// Wide tables can't shrink below their column min-widths; left bare they force
// the prose column wider than the viewport. A scroll wrapper (min-content 0)
// keeps the table inside its own horizontal scroll without stretching the chat,
// on the same card as a code block.
export function MarkdownTable({ node: _node, ...props }: ComponentProps<'table'> & ExtraProps) {
  return (
    <div className="prose-card markdown-table">
      <table {...props} />
    </div>
  )
}
