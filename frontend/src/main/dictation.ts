import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { DictationAvailability } from '../shared/dictation'
import { DictationModelManager } from './dictationModels'
import { startDictationProcess } from './dictationProcess'
import { canGrantAppPermission, trustedWindow } from './permissions'

const MAX_AUDIO_SAMPLES_PER_IPC = 160_000

export function registerDictation(): void {
  const binaryName = process.platform === 'win32' ? 'jaz-dictation.exe' : 'jaz-dictation'
  const executable = app.isPackaged
    ? join(process.resourcesPath, 'bin', binaryName)
    : join(app.getAppPath(), 'resources/bin', binaryName)
  const models = new DictationModelManager(join(app.getPath('userData'), 'dictation-models'))

  models.subscribe((state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('jaz:dictation:models-state', state)
      }
    }
  })

  let active: {
    id: string
    owner: WebContents
    process: ReturnType<typeof startDictationProcess>
    cancelled: boolean
  } | undefined

  const availability = async (): Promise<DictationAvailability> => {
    if (!existsSync(executable)) {
      return { available: false, reason: 'Rebuild or update Jaz to install TinyASR dictation.' }
    }
    return { available: true }
  }

  const validate = (event: IpcMainInvokeEvent, id: unknown): string => {
    if (!canGrantAppPermission(event.sender, 'media', {
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      requestingUrl: event.senderFrame?.url,
    })) {
      throw new Error('Dictation is only available in Jaz windows.')
    }
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) {
      throw new Error('Invalid dictation session.')
    }
    return id
  }

  ipcMain.handle('jaz:dictation:availability', (event) => {
    trustedWindow(event)
    return availability()
  })

  ipcMain.handle('jaz:dictation:models-state', (event) => {
    trustedWindow(event)
    return models.getState()
  })

  ipcMain.handle('jaz:dictation:models-download', (event, packId: unknown) => {
    trustedWindow(event)
    if (typeof packId !== 'string') {
      throw new Error('Invalid transcription pack ID.')
    }
    return models.downloadPack(packId)
  })

  ipcMain.handle('jaz:dictation:models-remove', (event, packId: unknown) => {
    trustedWindow(event)
    if (typeof packId !== 'string') {
      throw new Error('Invalid transcription pack ID.')
    }
    return models.removePack(packId)
  })

  ipcMain.handle('jaz:dictation:models-select', (event, packId: unknown, lang: unknown) => {
    trustedWindow(event)
    if (typeof packId !== 'string' || (lang !== undefined && typeof lang !== 'string')) {
      throw new Error('Invalid transcription pack selection.')
    }
    return models.selectPack(packId, lang)
  })

  ipcMain.handle('jaz:dictation:start', async (event, value) => {
    const id = validate(event, value)
    if (active) {
      throw new Error('Dictation is already recording in another composer.')
    }
    if (!existsSync(executable)) {
      throw new Error('TinyASR dictation binary is missing. Rebuild or update Jaz.')
    }
    const owner = event.sender
    const sessionPlaceholder = {
      id,
      owner,
      cancelled: false,
      process: undefined as unknown as ReturnType<typeof startDictationProcess>,
    }
    const cancel = () => {
      if (active === sessionPlaceholder) {
        sessionPlaceholder.cancelled = true
        sessionPlaceholder.process?.cancel()
        if (!sessionPlaceholder.process) {
          active = undefined
        }
      }
    }
    const navigate = (_event: unknown, _url: string, inPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame && !inPlace) {
        cancel()
      }
    }
    owner.once('destroyed', cancel)
    owner.once('render-process-gone', cancel)
    owner.on('did-start-navigation', navigate)
    active = sessionPlaceholder

    const cleanupListeners = () => {
      owner.removeListener('destroyed', cancel)
      owner.removeListener('render-process-gone', cancel)
      owner.removeListener('did-start-navigation', navigate)
    }

    try {
      const ready = await models.ensureSelectedReady(() => {
        if (!owner.isDestroyed()) {
          owner.send('jaz:dictation:event', id, { type: 'status', phase: 'downloading' })
        }
      })
      if (sessionPlaceholder.cancelled || active !== sessionPlaceholder || owner.isDestroyed()) {
        cleanupListeners()
        if (active === sessionPlaceholder) {
          active = undefined
        }
        return
      }
      sessionPlaceholder.process = startDictationProcess(
        executable,
        ['--model', ready.modelPath, '--vad', ready.vadPath, '--lang', ready.lang, '--pcm-stdin'],
        (update) => {
          if (!owner.isDestroyed()) {
            owner.send('jaz:dictation:event', id, update)
          }
        },
        () => {
          cleanupListeners()
          if (active === sessionPlaceholder) {
            active = undefined
          }
        },
      )
    } catch (error) {
      cleanupListeners()
      if (active === sessionPlaceholder) {
        active = undefined
      }
      throw error
    }
  })

  ipcMain.on('jaz:dictation:audio', (event, value: unknown, samples: unknown) => {
    if (!active || active.owner !== event.sender || active.id !== value || !active.process) {
      return
    }
    if (!canGrantAppPermission(event.sender, 'media', {
      isMainFrame: event.senderFrame === event.sender.mainFrame,
      requestingUrl: event.senderFrame?.url,
    })) {
      return
    }
    if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > MAX_AUDIO_SAMPLES_PER_IPC) {
      return
    }
    active.process.pushAudio(samples)
  })

  for (const action of ['stop', 'cancel'] as const) {
    ipcMain.handle('jaz:dictation:' + action, (event, value) => {
      const id = validate(event, value)
      if (active?.owner === event.sender && active.id === id) {
        if (action === 'cancel' && !active.process) {
          active.cancelled = true
          active = undefined
          return
        }
        active.process?.[action]()
      }
    })
  }
}
