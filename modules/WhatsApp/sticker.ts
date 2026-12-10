import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  prepareWAMessageMedia,
  proto,
  type WASocket
} from '@whiskeysockets/baileys'
import type { StickerKind } from '../Databases/stickers'

const maxInputSize = 20 * 1024 * 1024
const maxStickerSize = 500 * 1024
const maxDurationSeconds = 5
const mimeExtensions: Record<string, string> = {
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp'
}

export interface ConvertedSticker {
  webp: Buffer
  audio?: Buffer
  kind: StickerKind
  name: string
}

export class StickerInputError extends Error {}

const runCommand = (command: string, args: string[]): Promise<string> => {
  return new Promise((resolve, reject) => {
    const process = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    process.stdout.setEncoding('utf8')
    process.stderr.setEncoding('utf8')
    process.stdout.on('data', (chunk: string) => { stdout += chunk })
    process.stderr.on('data', (chunk: string) => { stderr += chunk })
    process.on('error', (error) => {
      reject(new Error(`${command} could not start: ${error.message}`))
    })
    process.on('close', (code) => {
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(stderr.trim() || `${command} exited with code ${code}`))
    })
  })
}

const videoHasAudio = async (inputPath: string): Promise<boolean> => {
  const streams = await runCommand('ffprobe', [
    '-v', 'error',
    '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_type',
    '-of', 'csv=p=0',
    inputPath
  ])
  return streams.length > 0
}

const scaleFilter = 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,' +
  'format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000'

const createWebp = async (inputPath: string, outputPath: string, animated: boolean): Promise<Buffer> => {
  const qualities = animated ? [60, 40, 25, 10, 1] : [80, 60, 40, 25, 10, 1]
  for (const quality of qualities) {
    const args = ['-y', '-loglevel', 'error', '-i', inputPath]
    if (animated) args.push('-t', String(maxDurationSeconds))
    args.push('-vf', `${animated ? 'fps=12,' : ''}${scaleFilter}`)
    if (!animated) args.push('-frames:v', '1')
    args.push('-an', '-c:v', animated ? 'libwebp_anim' : 'libwebp', '-q:v', String(quality))
    if (animated) args.push('-loop', '0')
    args.push(outputPath)
    await runCommand('ffmpeg', args)
    if ((await stat(outputPath)).size <= maxStickerSize) return readFile(outputPath)
  }
  throw new StickerInputError('Stiker masih terlalu besar. Coba gambar atau video yang lebih sederhana.')
}

export const convertSticker = async (
  file: Buffer,
  mimeType: string,
  fileName: string
): Promise<ConvertedSticker> => {
  const normalizedMime = mimeType.split(';', 1)[0].trim().toLowerCase()
  const extension = mimeExtensions[normalizedMime]
  if (!extension) throw new StickerInputError('Pilih gambar, GIF, atau video yang didukung.')
  if (file.length === 0) throw new StickerInputError('File yang dipilih kosong.')
  if (file.length > maxInputSize) throw new StickerInputError('Ukuran file maksimal 20 MB.')

  const directory = await mkdtemp(path.join(os.tmpdir(), 'whatsapp-sticker-'))
  const inputPath = path.join(directory, `input.${extension}`)
  const webpPath = path.join(directory, 'sticker.webp')
  const audioPath = path.join(directory, 'audio.ogg')
  const animated = normalizedMime === 'image/gif' || normalizedMime.startsWith('video/')
  try {
    await writeFile(inputPath, file)
    let audio: Buffer | undefined
    if (normalizedMime.startsWith('video/') && await videoHasAudio(inputPath)) {
      try {
        await runCommand('ffmpeg', [
          '-y', '-loglevel', 'error', '-i', inputPath,
          '-map', '0:a:0', '-t', String(maxDurationSeconds), '-vn',
          '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k',
          audioPath
        ])
        audio = await readFile(audioPath)
      } catch (error) {
        throw new StickerInputError(`Audio video gagal dikonversi: ${error instanceof Error ? error.message : error}`)
      }
    }

    const webp = await createWebp(inputPath, webpPath, animated)
    const kind: StickerKind = audio ? 'audio' : animated ? 'animated' : 'static'
    const name = path.parse(path.basename(fileName || 'Stiker')).name
    return { webp, audio, kind, name: name || 'Stiker' }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

let audioStickerEncoderPatched = false

const patchAudioStickerEncoder = (): void => {
  if (audioStickerEncoderPatched) return
  audioStickerEncoderPatched = true

  const stickerEncode = proto.Message.StickerMessage.encode
  proto.Message.StickerMessage.encode = function (message, writer) {
    const result = stickerEncode.call(this, message, writer)
    const audioMessage = Reflect.get(message, 'audioMessage')
    if (audioMessage) {
      proto.Message.AudioMessage.encode(audioMessage, result.uint32(210).fork()).ldelim()
    }
    return result
  }

  const messageEncode = proto.Message.encode
  proto.Message.encode = function (message, writer) {
    const result = messageEncode.call(this, message, writer)
    const audioStickerMessage = Reflect.get(message, 'audioStickerMessage')
    if (audioStickerMessage) {
      proto.Message.FutureProofMessage.encode(audioStickerMessage, result.uint32(1074).fork()).ldelim()
    }
    return result
  }
}

export const sendSticker = async (
  socket: WASocket,
  remote: string,
  sticker: Pick<ConvertedSticker, 'webp' | 'audio'>
): Promise<string> => {
  if (!sticker.audio) {
    const sent = await socket.sendMessage(remote, { sticker: sticker.webp })
    if (!sent?.key.id) throw new Error('WhatsApp did not return a sticker message ID')
    return sent.key.id
  }

  patchAudioStickerEncoder()
  const uploadOptions = { upload: socket.waUploadToServer }
  const { stickerMessage } = await prepareWAMessageMedia({ sticker: sticker.webp }, uploadOptions)
  const { audioMessage } = await prepareWAMessageMedia({
    audio: sticker.audio,
    mimetype: 'audio/ogg; codecs=opus',
    ptt: false
  }, uploadOptions)
  Object.assign(stickerMessage!, {
    isAnimated: true,
    width: 512,
    height: 512,
    audioMessage
  })

  const message = Object.assign(Object.create({ stickerMessage }), {
    audioStickerMessage: { message: { stickerMessage } },
    messageContextInfo: { messageSecret: randomBytes(32) }
  })
  return socket.relayMessage(remote, message, {})
}

export default {
  convertSticker,
  sendSticker,
  StickerInputError
}
