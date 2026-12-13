type NotesStorage = Pick<Storage, 'getItem' | 'setItem'>

const KEY = 'jaz.whatsNew'

// Whether this build's release notes are still to be shown: they are until
// dismissed here. A device with nothing stored is a fresh install, which starts
// from the current notes without being shown them.
export function notesUnseen(storage: NotesStorage, notes: string[]): boolean {
  const seen = storage.getItem(KEY)
  if (seen === null) dismissNotes(storage, notes)
  return notes.length > 0 && seen !== null && seen !== notes.join('\n')
}

export function dismissNotes(storage: NotesStorage, notes: string[]): void {
  storage.setItem(KEY, notes.join('\n'))
}
