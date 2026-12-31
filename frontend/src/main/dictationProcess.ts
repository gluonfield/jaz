import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { parseDictationEvent, type DictationEvent } from '../shared/dictation'

function writeFrame(stdin: NodeJS.WritableStream, tag: number, payload?: Buffer) {
  const header = Buffer.allocUnsafe(8)
  header.writeUInt32LE(tag, 0)
  header.writeUInt32LE(payload ? payload.byteLength : 0, 4)
  stdin.write(header)
  if (payload && payload.byteLength > 0) {
    stdin.write(payload)
  }
}

export function startDictationProcess(
  command: string,
  args: string[],
  emit: (event: DictationEvent) => void,
  onClose: () => void,
) {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout })
  let finished = false
  let stopping = false
  let timeout: ReturnType<typeof setTimeout> | undefined

  const dispose = () => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(timeout)
    lines.close()
    child.kill('SIGKILL')
    onClose()
  }
  const fail = (message: string) => {
    if (finished) {
      return
    }
    emit({ type: 'error', message })
    dispose()
  }
  const deadline = (ms: number, message: string) => {
    clearTimeout(timeout)
    timeout = setTimeout(() => fail(message), ms)
  }
  deadline(30_000, 'Dictation could not start. Please try again.')
  child.on('error', () => fail('Dictation could not start. Rebuild or update Jaz.'))
  child.stdin.on('error', () => fail('Dictation disconnected. Please try again.'))
  child.on('close', () => {
    if (!finished) {
      fail('Dictation ended before a transcript was ready. Please try again.')
    }
  })
  lines.on('line', (line) => {
    if (finished) {
      return
    }
    try {
      const event = parseDictationEvent(JSON.parse(line))
      if (event.type === 'status' && !stopping) {
        clearTimeout(timeout)
      }
      emit(event)
      if (event.type === 'complete' || event.type === 'error') {
        dispose()
      }
    } catch {
      fail('Dictation returned an invalid response. Please try again.')
    }
  })
  return {
    cancel: () => {
      if (!finished && !child.stdin.destroyed) {
        try {
          writeFrame(child.stdin, 2)
        } catch {
          // Process already closing.
        }
      }
      dispose()
    },
    pushAudio: (samples: Float32Array) => {
      if (finished || stopping || child.stdin.destroyed || samples.length === 0) {
        return
      }
      const copy = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
      writeFrame(child.stdin, 0, copy)
    },
    stop: () => {
      if (finished || stopping) {
        return
      }
      stopping = true
      writeFrame(child.stdin, 1)
      deadline(30_000, 'Transcription timed out. Please try again.')
    },
  }
}
