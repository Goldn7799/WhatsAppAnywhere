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

import { createWriteStream } from "node:fs";
import { access, mkdir, rename, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { getChatId, getContentType, normalizeMessageContent, type WAMessage } from "@whiskeysockets/baileys";
import main from "./main";
import type { chatHistoryT, chatPreviewT } from ".";
import parser from "./parser";
import WhatsApp from "../WhatsApp";
import CONFIG from "../../CONFIG";

const mediaCachePath = path.join(CONFIG.path.dbPath, 'MediaCache')
const mediaDownloads = new Map<string, Promise<void>>()

type MediaMetadata = {
  contentType: string,
  fileName?: string
}

type StickerMessageWithAudio = NonNullable<NonNullable<WAMessage['message']>['stickerMessage']> & {
  audioMessage?: NonNullable<WAMessage['message']>['audioMessage']
}

type MessageWithAudioSticker = NonNullable<WAMessage['message']> & {
  audioStickerMessage?: { message?: NonNullable<WAMessage['message']> }
}

const getStickerMessage = (
  message: WAMessage['message']
): StickerMessageWithAudio | undefined => {
  const content = normalizeMessageContent(message)
  if (content?.stickerMessage) return content.stickerMessage as StickerMessageWithAudio

  const audioSticker = (content as MessageWithAudioSticker | undefined)?.audioStickerMessage
  const wrappedContent = normalizeMessageContent(audioSticker?.message)
  return wrappedContent?.stickerMessage as StickerMessageWithAudio | undefined
}

const getMediaMetadata = (message: WAMessage, part: 'media' | 'audio'): MediaMetadata | undefined => {
  const content = normalizeMessageContent(message.message)
  if (part === 'audio') {
    const audio = getStickerMessage(message.message)?.audioMessage || content?.audioMessage
    return audio ? { contentType: audio.mimetype || 'audio/ogg; codecs=opus' } : undefined
  }
  if (content?.imageMessage) return { contentType: content.imageMessage.mimetype || 'image/jpeg' }
  if (content?.videoMessage) return { contentType: content.videoMessage.mimetype || 'video/mp4' }
  if (content?.audioMessage) return { contentType: content.audioMessage.mimetype || 'audio/ogg' }
  const sticker = getStickerMessage(message.message)
  if (sticker) return { contentType: sticker.mimetype || 'image/webp' }
  if (content?.documentMessage) {
    return {
      contentType: content.documentMessage.mimetype || 'application/octet-stream',
      fileName: content.documentMessage.fileName || undefined
    }
  }
}

const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

const downloadMediaToCache = async (message: WAMessage, filePath: string): Promise<void> => {
  const waSock = WhatsApp.connection.getWaSock()
  if (!waSock) throw new Error('WhatsApp is not connected; media is not cached')

  const tempPath = `${filePath}.${randomUUID()}.tmp`
  try {
    const mediaStream = await waSock.downloadMediaMessage(message, 'stream', {}, {
      logger: waSock.logger,
      reuploadRequest: waSock.updateMediaMessage
    })
    await pipeline(mediaStream, createWriteStream(tempPath))
    await rename(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true })
    throw error
  }
}

const isJidDisplayName = (displayName: string | undefined): boolean => {
  return Boolean(displayName && /@(lid|s\.whatsapp\.net|g\.us)$/i.test(displayName))
}

const resolveDisplayName = async (remote: string, message: WAMessage): Promise<string> => {
  const socket = WhatsApp.connection.getWaSock()
  const phoneJids = [message.key.remoteJidAlt, remote]

  for (const jid of phoneJids) {
    const phoneNumber = parser.jidToWaNumber(jid)
    if (phoneNumber) return phoneNumber
  }

  if (remote.endsWith('@lid') && socket) {
    try {
      const phoneJid = await socket.signalRepository.lidMapping.getPNForLID(remote)
      const phoneNumber = parser.jidToWaNumber(phoneJid || undefined)
      if (phoneNumber) return phoneNumber
    } catch (err) {
      console.error(`Unable to resolve WhatsApp LID ${remote}: ${err}`)
    }
  }

  const username = message.key.remoteJidUsername
  return username ? `@${username.replace(/^@/, '')}` : 'Kontak WhatsApp'
}

const get = (): chatHistoryT => {
  return main.getChatHistory()
}

const push = async (message: WAMessage): Promise<void> => {
  const remote = getChatId(message.key)
  if (remote) {
    const currentData = (main.getChatHistory()) || {}
    if (currentData[remote]?.chats?.some((chat) => chat.key.id === message.key.id)) return
    if (!currentData[remote]) {
      currentData[remote] = { chats: [] }
      if (remote.endsWith('@g.us')) {
        currentData[remote].group = await (WhatsApp.connection.getWaSock())?.groupMetadata(remote)
      };
    };
    try {
      if (!currentData[remote].profile || `${message.messageStubType}` === 'GROUP_CHANGE_ICON' || (await fetch(`${currentData[remote].profile}`, { method: 'HEAD' }))?.ok) currentData[remote].profile = await (WhatsApp.connection.getWaSock())?.profilePictureUrl(remote, 'image')
    } catch (err) { console.log(`${err}`) };
    if (currentData[remote].group) {
      currentData[remote].displayName = currentData[remote].group.subject || 'Grup WhatsApp'
    } else if (!message.key.fromMe && message.pushName) {
      currentData[remote].displayName = message.pushName
    } else if (
      !currentData[remote].displayName ||
      isJidDisplayName(currentData[remote].displayName) ||
      currentData[remote].displayName === 'Kontak WhatsApp'
    ) {
      currentData[remote].displayName = await resolveDisplayName(remote, message)
    }
    currentData[remote].chats?.push(message)
  };
}

const getPreview = async (): Promise<chatPreviewT[]> => {
  const thisChat = get() || {}
  const finalData: chatPreviewT[] = []
  for (const user in thisChat) {
    if(!user.includes('status') && !user.includes('newsletter')) {
      const userChat = thisChat[user].chats.filter((chat) => getContentType(chat.message || undefined) !== 'protocolMessage' )
      const thisChatProperties = thisChat[user]
      const lastChat = userChat[userChat.length - 1]
      if (lastChat) {
        if (
          !thisChatProperties.group &&
          (!thisChatProperties.displayName ||
            isJidDisplayName(thisChatProperties.displayName))
        ) {
          thisChatProperties.displayName = (!lastChat.key.fromMe && lastChat.pushName)
            ? lastChat.pushName
            : await resolveDisplayName(user, lastChat)
        }
        const messageContent = normalizeMessageContent(lastChat.message)
        const chatType = getContentType(messageContent || undefined)
        const mediaCaption = (chatType === 'videoMessage' || chatType === 'imageMessage') ? messageContent?.imageMessage?.caption || messageContent?.videoMessage?.caption || undefined : undefined
        const groupSender = lastChat.pushName ||
          parser.jidToWaNumber(lastChat.key.participantAlt || lastChat.key.participant || lastChat.participant || undefined) ||
          (lastChat.key.participantUsername ? `@${lastChat.key.participantUsername.replace(/^@/, '')}` : 'Kontak WhatsApp')
        const remote = getChatId(lastChat.key) || user
        finalData.push({
          remote,
          displayName: thisChatProperties.displayName,
          profile: thisChatProperties.profile,
          lastChat: `${(lastChat.key.fromMe) ? '[ME]: ' : (thisChatProperties.group) ? `${groupSender}: ` : ''}${(messageContent?.conversation) ? messageContent.conversation : (messageContent?.extendedTextMessage?.text) ? messageContent.extendedTextMessage.text : `[${chatType}] ${mediaCaption || ''}`}`,
          timestamp: (typeof(lastChat.messageTimestamp) === 'number') ? lastChat.messageTimestamp : Number(lastChat.messageTimestamp)
        })
      };
    };
  }
  finalData.sort((a, b) => Number(b.timestamp) - Number(a.timestamp))
  return finalData
}

const getUserChat = (jid: string): WAMessage[] | undefined => {
  const thisChat = get()
  const thisUserChat = (thisChat) ? thisChat[jid] : undefined
  return thisUserChat?.chats
}

const pushStickerMessage = async (
  remote: string,
  messageId: string,
  sticker: { id: string, kind: string, hasAudio: boolean }
): Promise<void> => {
  const chat = getUserChat(remote)
  const existing = chat?.find((message) => message.key.id === messageId)
  const existingSticker = existing ? getStickerMessage(existing.message) : undefined
  const stickerMessage = Object.assign({}, existingSticker, {
    mimetype: 'image/webp',
    isAnimated: sticker.kind !== 'static',
    historyId: sticker.id,
    ...(sticker.hasAudio ? { audioMessage: existingSticker?.audioMessage || {} } : {})
  })
  if (existing) {
    existing.message = { stickerMessage }
    return
  }
  const message: WAMessage = {
    key: { remoteJid: remote, id: messageId, fromMe: true },
    message: { stickerMessage },
    messageTimestamp: Math.floor(Date.now() / 1000)
  }
  await push(message)
}

const getMediaFile = async (remote: string, messageId: string, part: 'media' | 'audio' = 'media') => {
  const message = getUserChat(remote)?.find((chat) => chat.key.id === messageId)
  if (!message) return undefined

  const content = normalizeMessageContent(message.message)
  const stickerMessage = getStickerMessage(message.message)
  const audioMessage = stickerMessage?.audioMessage || content?.audioMessage
  const metadata = getMediaMetadata(message, part)
  if (!metadata) return undefined

  const cacheKey = createHash('sha256').update(`${remote}\0${messageId}\0${part}`).digest('hex')
  const filePath = path.join(mediaCachePath, `${cacheKey}.bin`)
  await mkdir(mediaCachePath, { recursive: true })

  if (!await fileExists(filePath)) {
    let download = mediaDownloads.get(cacheKey)
    if (!download) {
      const messageToDownload = part === 'audio' && audioMessage
        ? { ...message, message: { audioMessage } }
        : stickerMessage
          ? { ...message, message: { stickerMessage } }
        : message
      download = downloadMediaToCache(messageToDownload, filePath)
      mediaDownloads.set(cacheKey, download)
    }

    try {
      await download
    } finally {
      if (mediaDownloads.get(cacheKey) === download) mediaDownloads.delete(cacheKey)
    }
  }

  return {
    path: filePath,
    contentType: metadata.contentType,
    fileName: metadata.fileName
  }
}

export default {
  get,
  push,
  getPreview,
  getUserChat,
  pushStickerMessage,
  getMediaFile
}