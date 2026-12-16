import { Markdown } from '@tiptap/markdown'
import { Marked, type marked } from 'marked'

// Tiptap's Markdown otherwise registers every editor's syntax on marked's
// shared instance for good, changing how all other Markdown is read.
export const editorMarkdown = () => Markdown.configure({ marked: new Marked() as unknown as typeof marked })
