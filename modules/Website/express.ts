/**
 * @license
 * Copyright 2025 SGStudio Under Syeif Sultoni Akbar
 * 
 * Licensed under GNU General Public License Version 3 (the "License")
 * For more information on this, see
 * 
 *  https://www.gnu.org/licenses/
 * 
 * To "modify" a work means to copy from or adapt all or part of the work
 * in a fashion requiring copyright permission, other than the making of an
 * exact copy.  The resulting work is called a "modified version" of the
 * earlier work or a work "based on" the earlier work.
 */

import express from 'express'
import CONFIG from '../../CONFIG'
import { Server } from 'socket.io'
import http from 'http'
import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import Databases from '../Databases'
import auth from './auth'
import { getContentType } from '@whiskeysockets/baileys'
import WhatsApp from '../WhatsApp'

const app = express()
const server = http.createServer(app)
const io = new Server(server, { maxHttpBufferSize: 25 * 1024 * 1024 })

app.get('/api/media', async (req, res) => {
  const authorization = req.get('authorization')
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined
  if (!auth.checkAccess(token)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const remote = req.query.remote
  const messageId = req.query.id
  const part = req.query.part === 'audio' ? 'audio' : 'media'
  if (typeof remote !== 'string' || typeof messageId !== 'string') {
    res.status(400).json({ error: 'A chat ID and message ID are required' })
    return
  }

  try {
    let media: { path: string, contentType: string, fileName?: string } | undefined
    const storedSticker = await Databases.stickers.getForMessage(remote, messageId)
    if (storedSticker) {
      media = await Databases.stickers.getFile(storedSticker.id, part === 'audio' ? 'audio' : 'webp')
    } else {
      media = await Databases.chat.getMediaFile(remote, messageId, part)
      if (!media && part === 'audio') media = await Databases.stickers.getAudioForMessage(remote, messageId)
    }
    if (!media) {
      res.status(404).json({ error: 'Media message not found' })
      return
    }

    res.setHeader('Content-Type', media.contentType)
    res.setHeader('Content-Disposition', 'inline')
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.sendFile(media.path)
  } catch (error) {
    console.error(`Unable to retrieve WhatsApp media for ${remote}/${messageId}: ${error}`)
    if (!res.headersSent) res.status(502).json({ error: 'Unable to retrieve media from WhatsApp' })
  }
})

app.get('/api/stickers', async (req, res) => {
  const authorization = req.get('authorization')
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined
  if (!auth.checkAccess(token)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  try {
    res.setHeader('Cache-Control', 'no-store')
    res.json(await Databases.stickers.getHistory())
  } catch (error) {
    console.error(`Unable to load sticker history: ${error}`)
    res.status(500).json({ error: 'Unable to load sticker history' })
  }
})

app.get('/api/stickers/:id/:part', async (req, res) => {
  const authorization = req.get('authorization')
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined
  if (!auth.checkAccess(token)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }
  if (req.params.part !== 'webp' && req.params.part !== 'audio') {
    res.status(400).json({ error: 'Invalid sticker file type' })
    return
  }

  try {
    const file = await Databases.stickers.getFile(req.params.id, req.params.part)
    if (!file) {
      res.status(404).json({ error: 'Sticker file not found' })
      return
    }
    res.setHeader('Content-Type', file.contentType)
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.sendFile(file.path)
  } catch (error) {
    console.error(`Unable to retrieve sticker ${req.params.id}: ${error}`)
    if (!res.headersSent) res.status(500).json({ error: 'Unable to retrieve sticker file' })
  }
})

app.get('/', (_, res) => {
  res.sendFile(`${CONFIG.express.pagesRoot}/index.html`)
})

app.get('/:path', (req, res) => {
  const { path } = req.params
  if (path.includes('.')) {
    res.sendFile(`${CONFIG.express.pagesRoot}/${path}`)
  } else {
    res.sendFile(`${CONFIG.express.pagesRoot}/${path}/index.html`)
  }
})

app.get('/:path/:file', (req, res) => {
  const { path, file } = req.params
  res.sendFile(`${CONFIG.express.pagesRoot}/${path}/${file}`)
})

io.on('connection', (sock) => {
  console.log(`User Connected`)

  const cache = {
    chat: '',
    userChat: 0
  }
  let thisToken: string | undefined = undefined
  let isConnected = true
  let opennedUserChat: string | undefined = undefined
  let isNewOpennedUserChat: boolean = true

  sock.on('disconnect', (reason) => {
    console.log(`User Disconnected [${reason.toUpperCase()}]`)
    isConnected = false
  })

  sock.on('sendToken', (token) => {
    thisToken = token
    if (auth.checkAccess(thisToken)) sendAllUpdate()
  })
  sock.on('loginToken', ({ username, password }) => {
    const token = auth.login(username, password)
    if (token) {
      sock.emit('loginToken', token)
    } else sock.emit('loginToken', undefined)
  })

  const sendPartialUpdate = async () => {
    if (!auth.checkAccess(thisToken)) return
    const thisChatPreview = await Databases.chat.getPreview()
    if (JSON.stringify(thisChatPreview) !== cache.chat) {
      cache.chat = JSON.stringify(thisChatPreview)
      sock.emit('chatPreview', thisChatPreview)
    };
    
    if (opennedUserChat) {
      const thisUserChat = Databases.chat.getUserChat(opennedUserChat)
      const chatLength = thisUserChat?.length || 0
      if (chatLength > cache.userChat || isNewOpennedUserChat) {
        if (!isNewOpennedUserChat) sock.emit('userChat', thisUserChat?.slice(cache.userChat - chatLength))
        cache.userChat = chatLength
        isNewOpennedUserChat = false
      };
    };

    setTimeout(() => {
      if (isConnected) return sendPartialUpdate();
    }, 1200);
  }

  const sendAllUpdate = () => {
    console.log('User Login')
    sendPartialUpdate()
  }

  sock.on('userChat', (jid) => {
    if (!auth.checkAccess(thisToken)) return;
    opennedUserChat = jid
    isNewOpennedUserChat = true
    sock.emit('userChat', Databases.chat.getUserChat(jid))
  })
  sock.on('closeUserChat', () => {
    opennedUserChat = undefined
  })

  sock.on('checkToken', (token) => {
    sock.emit('checkToken', auth.checkAccess(token))
  })

  sock.on('checkLoginWA', () => {
    sock.emit('checkLoginWA', WhatsApp.connection.getIsWaLinked())
  })

  sock.on('getWhatsAppQR', (token) => {
    if (!auth.checkAccess(token)) {
      sock.emit('whatsappQR', { authorized: false, linked: false, qr: null })
      return
    }

    const linked = WhatsApp.connection.getIsWaLinked()
    const qr = linked ? undefined : WhatsApp.connection.getWaQrDataUrl()
    sock.emit('whatsappQR', { authorized: true, linked, qr: qr || null })
  })

  sock.emit('functionsGCT', getContentType.toString())

  sock.on('sendChat', (msg) => {
    if (!auth.checkAccess(thisToken)) return;
    if (opennedUserChat) WhatsApp.connection.getWaSock()?.sendMessage(opennedUserChat, { text: msg });
  })

  sock.on('getStickerHistory', async (respond) => {
    if (!auth.checkAccess(thisToken)) {
      if (typeof respond === 'function') respond({ ok: false, error: 'Unauthorized' })
      return
    }
    try {
      if (typeof respond === 'function') respond({ ok: true, stickers: await Databases.stickers.getHistory() })
    } catch (error) {
      console.error(`Unable to load sticker history: ${error}`)
      if (typeof respond === 'function') respond({ ok: false, error: 'Unable to load sticker history' })
    }
  })

  sock.on('createSticker', async (payload, respond) => {
    const acknowledge = (result: Record<string, unknown>) => {
      if (typeof respond === 'function') respond(result)
    }
    if (!auth.checkAccess(thisToken)) {
      acknowledge({ ok: false, error: 'Unauthorized' })
      return
    }
    const targetRemote = opennedUserChat
    if (!targetRemote) {
      acknowledge({ ok: false, error: 'Buka chat tujuan terlebih dahulu.' })
      return
    }
    if (!payload || typeof payload.mimeType !== 'string' || typeof payload.fileName !== 'string') {
      acknowledge({ ok: false, error: 'Data file stiker tidak valid.' })
      return
    }
    const upload = payload.data
    const uploadSize = Buffer.isBuffer(upload)
      ? upload.length
      : upload instanceof ArrayBuffer ? upload.byteLength
        : ArrayBuffer.isView(upload) ? upload.byteLength : 0
    if (!uploadSize || uploadSize > 20 * 1024 * 1024) {
      acknowledge({ ok: false, error: 'Ukuran file maksimal 20 MB.' })
      return
    }

    const file = Buffer.isBuffer(upload)
      ? upload
      : upload instanceof ArrayBuffer
        ? Buffer.from(upload)
        : Buffer.from(upload.buffer, upload.byteOffset, upload.byteLength)
    const waSock = WhatsApp.connection.getWaSock()
    if (!waSock) {
      acknowledge({ ok: false, error: 'WhatsApp belum siap. Coba lagi sebentar.' })
      return
    }

    try {
      const converted = await WhatsApp.sticker.convertSticker(file, payload.mimeType, payload.fileName)
      const entry = await Databases.stickers.add(converted)
      let messageId: string
      try {
        messageId = await WhatsApp.sticker.sendSticker(waSock, targetRemote, converted)
      } catch (error) {
        await Databases.stickers.remove(entry.id)
        throw error
      }
      await Databases.stickers.setSentMessage(entry.id, targetRemote, messageId)
      await Databases.chat.pushStickerMessage(targetRemote, messageId, entry)
      acknowledge({ ok: true, entry, messageId })
    } catch (error) {
      if (!(error instanceof WhatsApp.sticker.StickerInputError)) {
        console.error(`Unable to create and send sticker: ${error}`)
      }
      acknowledge({
        ok: false,
        error: error instanceof Error ? error.message : 'Gagal membuat stiker.'
      })
    }
  })

  sock.on('sendStickerFromHistory', async (id, respond) => {
    const acknowledge = (result: Record<string, unknown>) => {
      if (typeof respond === 'function') respond(result)
    }
    if (!auth.checkAccess(thisToken)) {
      acknowledge({ ok: false, error: 'Unauthorized' })
      return
    }
    const targetRemote = opennedUserChat
    if (!targetRemote) {
      acknowledge({ ok: false, error: 'Buka chat tujuan terlebih dahulu.' })
      return
    }
    if (typeof id !== 'string') {
      acknowledge({ ok: false, error: 'Stiker tidak valid.' })
      return
    }

    try {
      const entry = await Databases.stickers.getEntry(id)
      const webpFile = await Databases.stickers.getFile(id, 'webp')
      if (!entry || !webpFile) {
        acknowledge({ ok: false, error: 'Stiker tidak ditemukan di riwayat.' })
        return
      }
      const audioFile = entry.hasAudio ? await Databases.stickers.getFile(id, 'audio') : undefined
      const waSock = WhatsApp.connection.getWaSock()
      if (!waSock) {
        acknowledge({ ok: false, error: 'WhatsApp belum siap. Coba lagi sebentar.' })
        return
      }
      const messageId = await WhatsApp.sticker.sendSticker(waSock, targetRemote, {
        webp: await readFile(webpFile.path),
        audio: audioFile ? await readFile(audioFile.path) : undefined
      })
      await Databases.stickers.setSentMessage(id, targetRemote, messageId)
      await Databases.chat.pushStickerMessage(targetRemote, messageId, entry)
      acknowledge({ ok: true, entry, messageId })
    } catch (error) {
      console.error(`Unable to send sticker from history: ${error}`)
      acknowledge({ ok: false, error: error instanceof Error ? error.message : 'Gagal mengirim stiker.' })
    }
  })
})

server.listen(CONFIG.express.port, () => {
  console.log(`Openned connection at port ${CONFIG.express.port}`)
})