import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import CONFIG from '../../CONFIG'

export type StickerKind = 'static' | 'animated' | 'audio'

export interface StickerSentMessage {
  remote: string
  messageId: string
}

export interface StickerHistoryItem {
  id: string
  createdAt: number
  name: string
  kind: StickerKind
  hasAudio: boolean
  sentMessages?: StickerSentMessage[]
  remote?: string
  messageId?: string
}

const stickerDirectory = path.join(CONFIG.path.dbPath, 'Stickers')
const historyPath = path.join(stickerDirectory, 'history.json')
let history: StickerHistoryItem[] | undefined
let loadHistory: Promise<void> | undefined
let historyWriteQueue: Promise<void> = Promise.resolve()

const ensureHistory = async (): Promise<void> => {
  if (!loadHistory) {
    loadHistory = (async () => {
      await mkdir(stickerDirectory, { recursive: true })
      try {
        history = JSON.parse(await readFile(historyPath, 'utf8')) as StickerHistoryItem[]
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        history = []
        await writeHistory()
      }
    })()
  }
  await loadHistory
}

const writeHistory = (): Promise<void> => {
  const snapshot = JSON.stringify(history || [])
  const write = historyWriteQueue.then(async () => {
    const tempPath = `${historyPath}.${randomUUID()}.tmp`
    try {
      await writeFile(tempPath, snapshot)
      await rename(tempPath, historyPath)
    } finally {
      await rm(tempPath, { force: true })
    }
  })
  historyWriteQueue = write.then(() => undefined, () => undefined)
  return write
}

const safeName = (name: string): string => {
  const withoutControls = Array.from(name, (character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 ? '_' : character
  }).join('')
  const normalized = withoutControls.replace(/[<>:"/\\|?*]/g, '_').trim()
  return normalized.slice(0, 120) || 'Stiker'
}

const getById = async (id: string): Promise<StickerHistoryItem | undefined> => {
  if (!/^[\da-f-]{36}$/i.test(id)) return undefined
  await ensureHistory()
  return history?.find((sticker) => sticker.id === id)
}

const add = async (
  sticker: { webp: Buffer, audio?: Buffer, kind: StickerKind, name: string }
): Promise<StickerHistoryItem> => {
  await ensureHistory()
  const id = randomUUID()
  const entry: StickerHistoryItem = {
    id,
    createdAt: Date.now(),
    name: safeName(sticker.name),
    kind: sticker.kind,
    hasAudio: Boolean(sticker.audio)
  }
  const webpPath = path.join(stickerDirectory, `${id}.webp`)
  const audioPath = path.join(stickerDirectory, `${id}.ogg`)

  await writeFile(webpPath, sticker.webp, { flag: 'wx' })
  try {
    if (sticker.audio) await writeFile(audioPath, sticker.audio, { flag: 'wx' })
    history?.unshift(entry)
    await writeHistory()
    return entry
  } catch (error) {
    history = history?.filter((item) => item.id !== id)
    await rm(webpPath, { force: true })
    await rm(audioPath, { force: true })
    throw error
  }
}

const getHistory = async (): Promise<StickerHistoryItem[]> => {
  await ensureHistory()
  return (history || []).map((item) => ({ ...item }))
}

const getEntry = getById

const getFile = async (id: string, part: 'webp' | 'audio') => {
  const entry = await getById(id)
  if (!entry || (part === 'audio' && !entry.hasAudio)) return undefined
  return {
    path: path.join(stickerDirectory, `${entry.id}.${part === 'audio' ? 'ogg' : 'webp'}`),
    contentType: part === 'audio' ? 'audio/ogg; codecs=opus' : 'image/webp'
  }
}

const setSentMessage = async (id: string, remote: string, messageId: string): Promise<void> => {
  const entry = await getById(id)
  if (!entry) throw new Error('Sticker history entry not found')
  entry.sentMessages ??= []
  if (!entry.sentMessages.some((sent) => sent.remote === remote && sent.messageId === messageId)) {
    entry.sentMessages.push({ remote, messageId })
  }
  entry.remote = remote
  entry.messageId = messageId
  await writeHistory()
}

const getAudioForMessage = async (remote: string, messageId: string) => {
  const entry = await getForMessage(remote, messageId)
  if (!entry?.hasAudio) return undefined
  const audioFile = await getFile(entry.id, 'audio')
  return audioFile ? { ...audioFile, fileName: undefined } : undefined
}

const getForMessage = async (remote: string, messageId: string): Promise<StickerHistoryItem | undefined> => {
  await ensureHistory()
  const entry = history?.find((item) =>
    item.sentMessages?.some((sent) => sent.remote === remote && sent.messageId === messageId) ||
    (item.remote === remote && item.messageId === messageId)
  )
  return entry ? { ...entry } : undefined
}

const remove = async (id: string): Promise<void> => {
  const entry = await getById(id)
  if (!entry) return
  history = history?.filter((item) => item.id !== id)
  await writeHistory()
  await rm(path.join(stickerDirectory, `${id}.webp`), { force: true })
  await rm(path.join(stickerDirectory, `${id}.ogg`), { force: true })
}

export default {
  add,
  getHistory,
  getEntry,
  getFile,
  getForMessage,
  setSentMessage,
  getAudioForMessage,
  remove
}
