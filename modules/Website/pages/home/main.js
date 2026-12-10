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

/* global io */

import '../socket.io/socket.io.js'

const sock = io()
const tempData = {
  user: {}
}
const mediaCacheName = 'whatsapp-media-v1'
const mediaObjectUrls = new Set()
const stickerHistoryObjectUrls = new Set()
const stickerAudioByMessage = new Map()
const activeMessagesById = new Map()
const stickerVisibilityHandlers = new Map()
const stickerVisibilityState = new Map()
let activeStickerAudio
let stickerHistory = []
let stickerFilter = 'all'
let stickerHistoryLoading = false
let stickerUploadInProgress = false
let stickerSendInProgress = false
const stickerIntersectionObserver = typeof IntersectionObserver === 'undefined'
  ? undefined
  : new IntersectionObserver((entries) => {
    for (const entry of entries) setStickerTargetVisibility(entry.target, entry.isIntersecting)
  }, { threshold: 0.05 })

window.onload = () => {
  const token = localStorage.getItem('token')
  sock.emit('checkLoginWA')
  sock.on('checkLoginWA', (isLinked) => {
    if (!isLinked) {
      window.location.replace('./setup')
    }
  });
  if (token) {
    sock.emit('checkToken', token)
    sock.on('checkToken', (res) => {
      if (res) {
        sock.emit('sendToken', token)
        loadStickerHistory()
      } else {
        window.location.replace('./login')
      }
    })
  } else {
    window.location.replace('./login')
  }
}

const getContentType = (content) => {
  const messageContent = getMessageContent(content)
  if (messageContent?.stickerMessage) return 'stickerMessage'
  if (messageContent)
    return Object.keys(messageContent).find((k) => (k === "conversation" || k.includes("Message")) && k !== "senderKeyDistributionMessage");
}

function getMessageContent(content) {
  let message = content
  const wrappers = ['audioStickerMessage', 'ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage']
  for (let depth = 0; message && depth < 5; depth++) {
    const wrapper = wrappers.find((key) => message[key]?.message)
    if (!wrapper) break
    message = message[wrapper].message
  }
  return message
}

function previewMessageParser(text) {
  return text.replace('[ME]', 'You').replace('[stickerMessage]', '🌠 Sticker').replace('[audioMessage]', '🎧 Audio').replace('[imageMessage]', '📷 Image').replace('[videoMessage]', '🎥 Video').replace('[documentMessage]', '🗃️ File').replace('[locationMessage]', '🗺️ Location')
}

function messageParser(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll(/\*(.*?)\*/g, '<b>$1</b>')
    .replaceAll('\n', '<br/>')
}

const jidToWaNumber = (jid, formats) => {
  if (!jid) return undefined
  const [user, server] = jid.split('@')
  if (server !== 's.whatsapp.net') return undefined
  const number = user.split(':')[0]
  if (!/^\d+$/.test(number)) return undefined
  const blockOfNumber = number.split('')
  const format = formats || [2, 3, 4]
  const cout = [0, 0]
  let waNumber = '+'
  for (const blockNumber of blockOfNumber) {
    if (cout[0] >= format[cout[1]]) {
      if (cout[1] > 0) {
        waNumber += '-'
      } else {
        waNumber += ' '
      }
      cout[0] = 0
      cout[1]++
    };
    cout[0]++
    waNumber += blockNumber
  }
  return waNumber
}

function timeParser(timestamp) {
  const time = new Date(Number(timestamp) * 1000)
  const timeHours = time.getHours()
  const timeAmPm = (timeHours >= 12) ? 'PM' : 'AM'
  const time12 = (timeHours) ? timeHours % 12 : 12
  return `${time12}:${(time.getMinutes().toString().padStart(2, '0'))} ${timeAmPm}`
}

const chats = document.getElementById('chats')
let isFirst = true
let lastChat = undefined
function setStickerTargetVisibility(target, isIntersecting) {
  stickerVisibilityState.set(target, isIntersecting)
  const chatUser = document.getElementById('chatUser')
  const bounds = target.getBoundingClientRect()
  const inViewport = bounds.width > 0 && bounds.height > 0 &&
    bounds.bottom > 0 && bounds.right > 0 &&
    bounds.top < window.innerHeight && bounds.left < window.innerWidth
  const visible = isIntersecting && inViewport &&
    document.visibilityState === 'visible' &&
    !chatUser.classList.contains('d-none') &&
    !chatUser.classList.contains('hidden')
  for (const handler of stickerVisibilityHandlers.get(target) || []) handler(visible)
}

function refreshStickerPlayback() {
  for (const [target] of stickerVisibilityHandlers) {
    setStickerTargetVisibility(target, stickerVisibilityState.get(target) ?? true)
  }
}

function observeStickerTarget(target, handler) {
  let handlers = stickerVisibilityHandlers.get(target)
  if (!handlers) {
    handlers = new Set()
    stickerVisibilityHandlers.set(target, handlers)
  }
  handlers.add(handler)
  stickerVisibilityState.set(target, true)
  stickerIntersectionObserver?.observe(target)
  refreshStickerPlayback()
}

function observeStickerAnimation(image) {
  if (image.dataset.loopObserved === 'true') return
  image.dataset.loopObserved = 'true'
  const animationSource = image.src
  const transparentPixel = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='
  const startObserving = () => {
    if (!image.isConnected) return
    observeStickerTarget(image, (visible) => {
      if (!image.isConnected) return
      const desiredSource = visible ? animationSource : transparentPixel
      if (image.src !== desiredSource) image.src = desiredSource
    })
  }
  if (image.complete && image.naturalWidth > 0) startObserving()
  else image.addEventListener('load', startObserving, { once: true })
}

async function attachStickerAudio(card, visibilityTarget, endpoint) {
  if (card.querySelector('.sticker-audio-toggle')) return
  const showError = (message) => {
    let warning = card.querySelector('.sticker-audio-error')
    if (!warning) {
      warning = document.createElement('span')
      warning.className = 'sticker-audio-error'
      card.appendChild(warning)
    }
    warning.textContent = message
  }
  const audio = document.createElement('audio')
  audio.loop = true
  audio.muted = true
  audio.preload = 'auto'
  const toggle = document.createElement('button')
  toggle.className = 'sticker-audio-toggle'
  toggle.type = 'button'
  toggle.textContent = '🔇'
  toggle.setAttribute('aria-label', 'Aktifkan suara stiker')
  card.appendChild(toggle)

  toggle.addEventListener('click', async () => {
    if (audio.muted) {
      if (activeStickerAudio && activeStickerAudio.audio !== audio) {
        activeStickerAudio.audio.muted = true
        activeStickerAudio.toggle.textContent = '🔇'
        activeStickerAudio.toggle.setAttribute('aria-label', 'Aktifkan suara stiker')
      }
      audio.muted = false
      activeStickerAudio = { audio, toggle }
    } else {
      audio.muted = true
      if (activeStickerAudio?.audio === audio) activeStickerAudio = undefined
    }
    toggle.textContent = audio.muted ? '🔇' : '🔊'
    toggle.setAttribute('aria-label', audio.muted ? 'Aktifkan suara stiker' : 'Matikan suara stiker')
    if (!audio.muted && audio.paused) {
      try {
        await audio.play()
      } catch {
        showError('Audio tidak dapat diputar.')
      }
    }
  })

  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
    })
    if (!response.ok) throw new Error('Audio stiker tidak dapat dimuat.')
    const audioUrl = URL.createObjectURL(await response.blob())
    mediaObjectUrls.add(audioUrl)
    audio.src = audioUrl
    card.appendChild(audio)
    observeStickerTarget(visibilityTarget, async (visible) => {
      if (visible && audio.paused) {
        try {
          await audio.play()
        } catch {
          toggle.title = 'Tekan untuk mengaktifkan audio stiker'
        }
      } else if (!visible && !audio.paused) audio.pause()
    })
  } catch (error) {
    toggle.remove()
    showError(error instanceof Error ? error.message : 'Audio stiker tidak dapat dimuat.')
  }
}

function clearStickerPlayback() {
  for (const [target, handlers] of stickerVisibilityHandlers) {
    for (const handler of handlers) handler(false)
    stickerIntersectionObserver?.unobserve(target)
  }
  if (activeStickerAudio) {
    activeStickerAudio.audio.pause()
    activeStickerAudio.audio.muted = true
    activeStickerAudio.toggle.textContent = '🔇'
    activeStickerAudio.toggle.setAttribute('aria-label', 'Aktifkan suara stiker')
    activeStickerAudio = undefined
  }
  stickerVisibilityHandlers.clear()
  stickerVisibilityState.clear()
}

document.addEventListener('visibilitychange', refreshStickerPlayback)
window.addEventListener('scroll', refreshStickerPlayback, { capture: true, passive: true })
window.addEventListener('resize', refreshStickerPlayback)

function clearMediaObjectUrls() {
  clearStickerPlayback()
  for (const url of mediaObjectUrls) URL.revokeObjectURL(url)
  mediaObjectUrls.clear()
}

async function openChat(jid) {
  document.getElementById('chatUser').classList.remove('d-none')
  document.getElementById('chatUser').classList.add('show')
  clearMediaObjectUrls()
  document.getElementById('chats').innerHTML = ''
  await new Promise ((resolve) => {
    setTimeout(() => {
      document.getElementById('homePG').classList.add('d-none')
      document.getElementById('chatUser').classList.remove('show')
      resolve()
    }, 200);
  })

  isFirst = true
  lastChat = undefined
  const thisTempUser = tempData.user[jid]
  const chatUser = document.getElementById('chatUser')
  activeMessagesById.clear()
  stickerAudioByMessage.clear()
  closeStickerPicker()
  chatUser.querySelector('img').src = thisTempUser.profile || './userpic.png'
  chatUser.querySelector('.username').innerHTML = thisTempUser.displayName

  setTimeout(() => {
    sock.emit('userChat', jid)
  }, 200);
}

function toChat(chat) {
  const thisElement = document.createElement('div')
  thisElement.classList.add('thisChat')
  thisElement.id = chat.key.id
  const messageContent = getMessageContent(chat.message)
  const chatType = getContentType(messageContent)
  const mediaCaption = messageContent?.imageMessage?.caption || messageContent?.videoMessage?.caption || messageContent?.documentMessage?.caption || undefined
  const thisParticipant = chat.key?.participantAlt || chat.participantAlt || chat.key?.participant || chat.participant || `${chat.key.fromMe}`
  const participantUsername = chat.key?.participantUsername || chat.participantUsername
  const participantName = jidToWaNumber(thisParticipant) || (participantUsername ? `@${participantUsername.replace(/^@/, '')}` : 'Kontak WhatsApp')
  if (chat.key.fromMe) thisElement.classList.add('fromMe') 
    else thisElement.classList.add('sender');
  if (isFirst) thisElement.classList.add('render');
  if (lastChat !== thisParticipant) {
    if (chat.key.fromMe) {
      thisElement.classList.add('right')
    } else {
      thisElement.classList.add('left')
    }
  };
  const text = messageContent?.conversation || messageContent?.extendedTextMessage?.text
  const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage', 'documentMessage']
  const hasMedia = mediaTypes.includes(chatType)
  const location = messageContent?.locationMessage || messageContent?.liveLocationMessage
  const contact = messageContent?.contactMessage || messageContent?.contactsArrayMessage?.contacts?.[0]
  const reply = getReplyPreview(messageContent, chat)
  let audioStickerEntry = stickerAudioByMessage.get(chat.key.id)
  if (!audioStickerEntry && chatType === 'stickerMessage' && messageContent[chatType]?.historyId) {
    const stickerContent = messageContent[chatType]
    audioStickerEntry = {
      id: stickerContent.historyId,
      kind: stickerContent.isAnimated ? (stickerContent.audioMessage ? 'audio' : 'animated') : 'static',
      hasAudio: Boolean(stickerContent.audioMessage)
    }
    stickerAudioByMessage.set(chat.key.id, audioStickerEntry)
  }
  thisElement.innerHTML = `
    <div class="message">
      ${(chat.key.remoteJid.endsWith('@g.us') && !chat.key.fromMe) ? `<p class="name${(chat.pushName) ? ' hasName' : ''}">${(chat.pushName) ? `<span>${chat.pushName}</span>` : ''}<span>${participantName}</span></p>` : ''}
      ${reply ? '<button class="reply-preview" type="button"></button>' : ''}
      ${text || mediaCaption ? `<p class="thisMsg">${messageParser(text || mediaCaption)}</p>` : ''}
      <p class="time">${timeParser(chat.messageTimestamp)}</p>
    </div>
    <div id="${chat.key.id}reaction" class="reaction d-none"></div>
  `
  const bubble = thisElement.querySelector('.message')
  if (reply) renderReplyPreview(bubble.querySelector('.reply-preview'), reply)
  if (hasMedia) {
    renderMediaCard(bubble, chat, chatType, messageContent[chatType], audioStickerEntry)
  } else if (location) {
    const latitude = Number(location.degreesLatitude)
    const longitude = Number(location.degreesLongitude)
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      const locationCard = document.createElement('a')
      locationCard.className = 'location-card'
      locationCard.href = `https://maps.google.com/?q=${latitude},${longitude}`
      locationCard.target = '_blank'
      locationCard.rel = 'noopener noreferrer'
      locationCard.textContent = `🗺️ ${location.name || location.address || 'Buka lokasi di peta'}`
      bubble.insertBefore(locationCard, bubble.querySelector('.time'))
    }
  } else if (contact) {
    const contactCard = document.createElement('div')
    contactCard.className = 'contact-card'
    contactCard.textContent = `👤 ${contact.displayName || 'Kontak'}`
    bubble.insertBefore(contactCard, bubble.querySelector('.time'))
  }
  lastChat = thisParticipant
  return thisElement
}

function getReplyPreview(messageContent, chat) {
  const contextInfo = Object.values(messageContent || {}).find((part) => part && typeof part === 'object' && part.contextInfo)?.contextInfo
  if (!contextInfo?.stanzaId && !contextInfo?.quotedMessage) return undefined

  const quotedMessage = activeMessagesById.get(contextInfo.stanzaId) || contextInfo.quotedMessage
  const quotedContent = getMessageContent(quotedMessage?.message || quotedMessage)
  const quotedType = getContentType(quotedContent)
  const quotedMessageText = quotedContent?.conversation || quotedContent?.extendedTextMessage?.text
  const mediaLabels = {
    imageMessage: 'Foto',
    videoMessage: 'Video',
    audioMessage: 'Pesan suara',
    stickerMessage: 'Stiker',
    documentMessage: 'Dokumen',
    locationMessage: 'Lokasi',
    liveLocationMessage: 'Lokasi',
    contactMessage: 'Kontak',
    contactsArrayMessage: 'Kontak'
  }
  const quotedCaption = quotedContent?.imageMessage?.caption ||
    quotedContent?.videoMessage?.caption ||
    quotedContent?.documentMessage?.caption
  const mediaLabel = mediaLabels[quotedType]
  const participant = quotedMessage?.key?.participantAlt ||
    quotedMessage?.key?.participant ||
    contextInfo.participant ||
    contextInfo.remoteJid
  const participantUsername = quotedMessage?.key?.participantUsername
  const author = quotedMessage?.key?.fromMe
    ? 'Anda'
    : quotedMessage?.pushName ||
      jidToWaNumber(participant) ||
      (participantUsername ? `@${participantUsername.replace(/^@/, '')}` : undefined) ||
      (chat.key.fromMe
        ? tempData.user[chat.key.remoteJid]?.displayName || 'Kontak WhatsApp'
        : 'Anda')

  return {
    id: contextInfo.stanzaId,
    author,
    text: quotedMessageText || quotedCaption || mediaLabel || 'Pesan',
    thumbnail: quotedType ? thumbnailDataUrl(quotedContent[quotedType]?.jpegThumbnail) : undefined
  }
}

function renderReplyPreview(element, reply) {
  element.setAttribute('aria-label', `Balasan untuk ${reply.author}: ${reply.text}`)
  const textContent = document.createElement('span')
  textContent.className = 'reply-preview-content'
  const author = document.createElement('span')
  author.className = 'reply-preview-author'
  author.textContent = reply.author
  const preview = document.createElement('span')
  preview.className = 'reply-preview-text'
  preview.textContent = reply.text
  textContent.append(author, preview)
  element.appendChild(textContent)

  if (reply.thumbnail) {
    const thumbnail = document.createElement('img')
    thumbnail.className = 'reply-preview-thumbnail'
    thumbnail.src = reply.thumbnail
    thumbnail.alt = ''
    element.appendChild(thumbnail)
  }
  if (reply.id) {
    element.addEventListener('click', () => {
      const originalMessage = document.getElementById(reply.id)
      if (!originalMessage) return
      originalMessage.scrollIntoView({ behavior: 'smooth', block: 'center' })
      originalMessage.classList.add('quoted-highlight')
      setTimeout(() => originalMessage.classList.remove('quoted-highlight'), 1300)
    })
  } else {
    element.disabled = true
  }
}

function renderMediaCard(bubble, chat, type, mediaContent, audioStickerEntry) {
  const card = document.createElement('div')
  card.className = `media-card media-card-${type.replace('Message', '')}`
  if (audioStickerEntry) card.dataset.audioStickerId = audioStickerEntry.id
  const isVisualMedia = ['imageMessage', 'stickerMessage', 'videoMessage'].includes(type)
  const title = {
    imageMessage: 'Gambar',
    videoMessage: 'Video',
    audioMessage: 'Audio / voice note',
    stickerMessage: 'Stiker',
    documentMessage: mediaContent.fileName || 'Dokumen'
  }[type] || 'Media'
  const downloadButton = document.createElement('button')
  downloadButton.className = `media-download${isVisualMedia ? ' media-download-overlay' : ''}`
  downloadButton.type = 'button'
  downloadButton.setAttribute('aria-label', `Unduh ${title}`)
  downloadButton.innerHTML = `<svg class="media-download-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg><span>${formatMediaSize(mediaContent.fileLength) || `Unduh ${title}`}</span>`
  const status = document.createElement('p')
  status.className = 'media-status'
  status.setAttribute('role', 'status')
  if (isVisualMedia) {
    const thumbnail = document.createElement('div')
    thumbnail.className = `media-thumb-wrap${type === 'stickerMessage' ? ' sticker-thumb-wrap' : ''}`
    const thumbnailUrl = thumbnailDataUrl(mediaContent.jpegThumbnail)
    if (thumbnailUrl) {
      const image = document.createElement('img')
      image.className = 'media-thumb'
      image.src = thumbnailUrl
      image.alt = ''
      image.addEventListener('load', () => {
        const bounds = fitMediaDimensions(image.naturalWidth, image.naturalHeight, type === 'stickerMessage')
        thumbnail.style.width = `${bounds.width}px`
        thumbnail.style.height = `${bounds.height}px`
      }, { once: true })
      thumbnail.appendChild(image)
    } else {
      thumbnail.classList.add('media-thumb-placeholder')
      thumbnail.textContent = type === 'stickerMessage' ? '🌠' : type === 'videoMessage' ? '▶' : '📷'
    }
    if (type === 'videoMessage') thumbnail.classList.add('video-thumb-wrap')
    thumbnail.append(downloadButton, status)
    card.appendChild(thumbnail)
  } else if (type === 'audioMessage') {
    const audioPreview = document.createElement('div')
    audioPreview.className = 'audio-download-preview'
    audioPreview.append(createWaveform(mediaContent.waveform), downloadButton, status)
    card.appendChild(audioPreview)
  } else {
    card.append(downloadButton, status)
  }
  bubble.insertBefore(card, bubble.querySelector('.time'))

  downloadButton.addEventListener('click', async () => {
    downloadButton.disabled = true
    downloadButton.textContent = 'Mengunduh...'
    status.textContent = ''
    try {
      const stickerEntry = stickerAudioByMessage.get(chat.key.id) || audioStickerEntry
      const mediaUrl = type === 'stickerMessage' && stickerEntry?.id
        ? new URL(`/api/stickers/${encodeURIComponent(stickerEntry.id)}/webp`, window.location.origin)
        : new URL('/api/media', window.location.origin)
      if (mediaUrl.pathname === '/api/media') {
        mediaUrl.searchParams.set('remote', chat.key.remoteJid)
        mediaUrl.searchParams.set('id', chat.key.id)
      }
      const cache = 'caches' in window ? await caches.open(mediaCacheName) : undefined
      let response = cache ? await cache.match(mediaUrl.href) : undefined
      if (!response) {
        const token = localStorage.getItem('token')
        response = await fetch(mediaUrl.href, {
          headers: { Authorization: `Bearer ${token || ''}` }
        })
        if (!response.ok) {
          if (response.status === 401) throw new Error('Sesi login tidak valid.')
          if (response.status === 404) throw new Error('Stiker atau media tidak ditemukan di DataStore maupun riwayat chat.')
          throw new Error(`Media gagal diunduh (HTTP ${response.status}). Coba lagi.`)
        }
        if (cache) await cache.put(mediaUrl.href, response.clone())
      }

      const objectUrl = URL.createObjectURL(await response.blob())
      mediaObjectUrls.add(objectUrl)
      const previousBounds = card.getBoundingClientRect()
      card.replaceChildren()
      if (type === 'imageMessage' || type === 'stickerMessage') {
        const preview = document.createElement('img')
        preview.className = `media-preview${type === 'stickerMessage' ? ' sticker-preview' : ''}`
        preview.src = objectUrl
        preview.alt = title
        if (mediaContent.width && mediaContent.height) {
          const bounds = fitMediaDimensions(mediaContent.width, mediaContent.height, type === 'stickerMessage')
          preview.style.width = `${bounds.width}px`
          preview.style.height = `${bounds.height}px`
        }
        preview.addEventListener('load', () => {
          const bounds = fitMediaDimensions(preview.naturalWidth, preview.naturalHeight, type === 'stickerMessage')
          preview.style.width = `${bounds.width}px`
          preview.style.height = `${bounds.height}px`
        }, { once: true })
        card.appendChild(preview)
      } else if (type === 'audioMessage') {
        renderAudioPlayer(card, objectUrl, mediaContent.waveform)
      } else if (type === 'videoMessage') {
        renderVideoPlayer(card, objectUrl, mediaContent.width, mediaContent.height)
      } else {
        const preview = document.createElement('a')
        preview.className = 'media-preview'
        preview.href = objectUrl
        preview.download = mediaContent.fileName || 'whatsapp-media'
        preview.textContent = `Simpan ${mediaContent.fileName || 'dokumen'}`
        card.appendChild(preview)
      }
      if (type === 'stickerMessage') {
        const stickerHistoryEntry = stickerAudioByMessage.get(chat.key.id)
        const embeddedAudio = Boolean(mediaContent.audioMessage)
        const stickerImage = card.querySelector('.media-preview')
        if (stickerImage instanceof HTMLImageElement && (stickerHistoryEntry?.hasAudio || embeddedAudio)) {
          const audioPath = stickerHistoryEntry?.hasAudio
            ? `/api/stickers/${encodeURIComponent(stickerHistoryEntry.id)}/audio`
            : `/api/media?remote=${encodeURIComponent(chat.key.remoteJid)}&id=${encodeURIComponent(chat.key.id)}&part=audio`
          attachStickerAudio(card, stickerImage, audioPath)
        }
        if (mediaContent.isAnimated || stickerHistoryEntry?.kind === 'animated' || stickerHistoryEntry?.kind === 'audio') {
          if (stickerImage instanceof HTMLImageElement) observeStickerAnimation(stickerImage)
        }
      }
      animateMediaMorph(card, previousBounds)
    } catch (error) {
      downloadButton.disabled = false
      downloadButton.innerHTML = `<svg class="media-download-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg><span>${formatMediaSize(mediaContent.fileLength) || 'Coba lagi'}</span>`
      status.textContent = error instanceof Error ? error.message : 'Media gagal diunduh.'
    }
  })
  if (type === 'stickerMessage' && audioStickerEntry?.id) downloadButton.click()
}

function formatMediaSize(value) {
  let bytes = Number(value)
  if (!Number.isFinite(bytes) && value && typeof value === 'object' && Number.isFinite(value.low) && Number.isFinite(value.high)) {
    bytes = (value.high >>> 0) * 4294967296 + (value.low >>> 0)
  }
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function thumbnailDataUrl(thumbnail) {
  if (!thumbnail) return undefined
  const input = thumbnail.data && Array.isArray(thumbnail.data) ? thumbnail.data : thumbnail
  let bytes
  if (input instanceof Uint8Array) bytes = input
  else if (Array.isArray(input)) bytes = Uint8Array.from(input)
  else return undefined
  if (!bytes.length) return undefined

  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  }
  return `data:image/jpeg;base64,${btoa(binary)}`
}

function fitMediaDimensions(width, height, sticker = false) {
  const maxWidth = sticker ? 140 : Math.min(window.innerWidth * 0.78, 440)
  const maxHeight = sticker ? 140 : Math.min(window.innerHeight * 0.6, 480)
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

function createWaveform(waveform, interactive = false) {
  const bars = document.createElement('div')
  bars.className = 'audio-waveform'
  const source = waveform?.data && Array.isArray(waveform.data) ? waveform.data : waveform
  let values = source && typeof source.length === 'number'
    ? Array.from(source).slice(0, 40).map(Number)
    : []
  if (values.length < 4 || values.some((value) => !Number.isFinite(value)) || values.every((value) => value === 0)) {
    values = Array.from({ length: 32 }, (_, index) => 40 + Math.abs(Math.sin(index * 1.7)) * 210)
  }
  const max = Math.max(...values, 1)
  values.forEach((value, index) => {
    const bar = document.createElement('span')
    bar.style.height = `${Math.max(18, Math.round((value / max) * 100))}%`
    bar.dataset.index = String(index)
    bars.appendChild(bar)
  })
  if (interactive) bars.classList.add('interactive')
  return bars
}

function formatPlayerTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00'
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function renderAudioPlayer(container, source, waveform) {
  const player = document.createElement('div')
  player.className = 'audio-player'
  const audio = document.createElement('audio')
  audio.src = source
  audio.preload = 'metadata'
  const playButton = document.createElement('button')
  playButton.type = 'button'
  playButton.className = 'audio-play'
  playButton.setAttribute('aria-label', 'Putar voice note')
  playButton.textContent = '▶'
  const bars = createWaveform(waveform, true)
  const duration = document.createElement('span')
  duration.className = 'audio-duration'
  duration.textContent = '0:00'
  player.append(playButton, bars, duration, audio)

  const updateProgress = () => {
    const progress = audio.duration ? audio.currentTime / audio.duration : 0
    const activeCount = Math.round(progress * bars.children.length)
    Array.from(bars.children).forEach((bar, index) => bar.classList.toggle('played', index < activeCount))
    duration.textContent = audio.currentTime > 0
      ? formatPlayerTime(audio.currentTime)
      : formatPlayerTime(audio.duration)
  }
  playButton.addEventListener('click', async () => {
    if (audio.paused) {
      try {
        await audio.play()
      } catch {
        duration.textContent = 'Tidak dapat diputar'
      }
    } else audio.pause()
  })
  audio.addEventListener('play', () => { playButton.textContent = '❚❚' })
  audio.addEventListener('pause', () => { playButton.textContent = '▶' })
  audio.addEventListener('ended', () => { audio.currentTime = 0; updateProgress() })
  audio.addEventListener('loadedmetadata', updateProgress)
  audio.addEventListener('timeupdate', updateProgress)
  bars.addEventListener('click', (event) => {
    if (!audio.duration) return
    const bounds = bars.getBoundingClientRect()
    audio.currentTime = ((event.clientX - bounds.left) / bounds.width) * audio.duration
    updateProgress()
  })
  container.appendChild(player)
}

function animateMediaMorph(card, previousBounds) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const playAnimation = () => {
    const nextBounds = card.getBoundingClientRect()
    if (!previousBounds.width || !previousBounds.height || !nextBounds.width || !nextBounds.height) {
      card.classList.add('media-morph-enter')
      return
    }

    const translateX = previousBounds.left - nextBounds.left
    const translateY = previousBounds.top - nextBounds.top
    const scaleX = previousBounds.width / nextBounds.width
    const scaleY = previousBounds.height / nextBounds.height
    if (typeof card.animate === 'function') {
      card.animate([
        {
          transformOrigin: 'top left',
          transform: `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY})`,
          opacity: 0.78,
          filter: 'blur(1px)',
          borderRadius: '16px'
        },
        {
          transformOrigin: 'top left',
          transform: 'translate(0, 0) scale(1, 1)',
          opacity: 1,
          filter: 'blur(0)',
          borderRadius: '10px'
        }
      ], {
        duration: 440,
        easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'
      })
    } else card.classList.add('media-morph-enter')
  }
  requestAnimationFrame(playAnimation)
}

function renderVideoPlayer(container, source, width, height) {
  const player = document.createElement('div')
  player.className = 'video-player'
  const video = document.createElement('video')
  video.src = source
  video.preload = 'metadata'
  video.playsInline = true
  if (width && height) {
    const bounds = fitMediaDimensions(width, height)
    video.style.width = `${bounds.width}px`
    video.style.height = `${bounds.height}px`
    player.style.width = `${bounds.width}px`
  }
  const centerPlay = document.createElement('button')
  centerPlay.type = 'button'
  centerPlay.className = 'video-center-play'
  centerPlay.setAttribute('aria-label', 'Putar video')
  centerPlay.textContent = '▶'
  const controls = document.createElement('div')
  controls.className = 'video-controls'
  const playButton = document.createElement('button')
  playButton.type = 'button'
  playButton.setAttribute('aria-label', 'Putar atau jeda video')
  playButton.textContent = '▶'
  const seek = document.createElement('input')
  seek.type = 'range'
  seek.min = '0'
  seek.max = '1000'
  seek.value = '0'
  seek.setAttribute('aria-label', 'Posisi video')
  const time = document.createElement('span')
  time.textContent = '0:00'
  controls.append(playButton, seek, time)
  player.append(video, centerPlay, controls)
  container.appendChild(player)

  const togglePlayback = async () => {
    if (video.paused) {
      try {
        await video.play()
      } catch {
        time.textContent = 'Tidak dapat diputar'
      }
    } else video.pause()
  }
  const updatePlayer = () => {
    const progress = video.duration ? video.currentTime / video.duration : 0
    seek.value = String(Math.round(progress * 1000))
    time.textContent = formatPlayerTime(video.currentTime || video.duration)
    centerPlay.hidden = !video.paused
    playButton.textContent = video.paused ? '▶' : '❚❚'
  }
  centerPlay.addEventListener('click', togglePlayback)
  playButton.addEventListener('click', togglePlayback)
  video.addEventListener('click', togglePlayback)
  video.addEventListener('play', updatePlayer)
  video.addEventListener('pause', updatePlayer)
  video.addEventListener('timeupdate', updatePlayer)
  video.addEventListener('loadedmetadata', updatePlayer)
  video.addEventListener('loadedmetadata', () => {
    const bounds = fitMediaDimensions(video.videoWidth, video.videoHeight)
    video.style.width = `${bounds.width}px`
    video.style.height = `${bounds.height}px`
    player.style.width = `${bounds.width}px`
  }, { once: true })
  video.addEventListener('ended', updatePlayer)
  seek.addEventListener('input', () => {
    if (video.duration) video.currentTime = (Number(seek.value) / 1000) * video.duration
  })
}

function setStickerPickerStatus(message) {
  const status = document.getElementById('stickerPickerStatus')
  if (status) status.textContent = message
}

function getStickerAuthHeaders() {
  return { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
}

function loadStickerHistory() {
  if (stickerHistoryLoading) return
  stickerHistoryLoading = true
  sock.timeout(15000).emit('getStickerHistory', (timeoutError, result) => {
    stickerHistoryLoading = false
    if (timeoutError || !result?.ok || !Array.isArray(result.stickers)) {
      setStickerPickerStatus(result?.error || 'Riwayat stiker tidak dapat dimuat.')
      return
    }
    stickerHistory = result.stickers
    renderStickerHistory()
  })
}

function clearStickerHistoryObjectUrls() {
  for (const url of stickerHistoryObjectUrls) URL.revokeObjectURL(url)
  stickerHistoryObjectUrls.clear()
}

function renderStickerHistory() {
  const grid = document.getElementById('stickerGrid')
  if (!grid) return
  clearStickerHistoryObjectUrls()
  grid.replaceChildren()

  const createTile = document.createElement('button')
  createTile.type = 'button'
  createTile.className = 'sticker-create-tile'
  createTile.innerHTML = '<span class="sticker-create-icon"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M25 17v-9a3 3 0 0 0-3-3H9a3 3 0 0 0-3 3v16a3 3 0 0 0 3 3h7"/><path d="M20 24h9M24.5 19.5v9"/></svg></span><span>Create</span>'
  createTile.addEventListener('click', () => document.getElementById('stickerFileInput').click())
  grid.appendChild(createTile)

  const visibleStickers = stickerFilter === 'all'
    ? stickerHistory
    : stickerHistory.filter((sticker) => sticker.kind === stickerFilter)
  for (const sticker of visibleStickers) {
    const tile = document.createElement('button')
    tile.type = 'button'
    tile.className = 'sticker-history-tile'
    tile.title = sticker.name
    tile.setAttribute('aria-label', `Kirim stiker ${sticker.name}`)
    const image = document.createElement('img')
    image.alt = ''
    image.loading = 'lazy'
    tile.appendChild(image)
    if (sticker.hasAudio) {
      const audioBadge = document.createElement('span')
      audioBadge.className = 'sticker-history-audio'
      audioBadge.textContent = '🔊'
      tile.appendChild(audioBadge)
    }
    tile.addEventListener('click', () => sendStickerFromHistory(sticker))
    grid.appendChild(tile)
    loadStickerHistoryImage(sticker, image)
  }
  if (!visibleStickers.length) {
    const empty = document.createElement('p')
    empty.className = 'sticker-history-empty'
    empty.textContent = stickerFilter === 'all' ? 'Belum ada stiker. Tekan Create untuk membuat.' : 'Belum ada stiker pada kategori ini.'
    grid.appendChild(empty)
  }
}

async function loadStickerHistoryImage(sticker, image) {
  try {
    const response = await fetch(`/api/stickers/${encodeURIComponent(sticker.id)}/webp`, {
      headers: getStickerAuthHeaders()
    })
    if (!response.ok) throw new Error('Stiker gagal dimuat dari DataStore.')
    const url = URL.createObjectURL(await response.blob())
    if (!image.isConnected) {
      URL.revokeObjectURL(url)
      return
    }
    stickerHistoryObjectUrls.add(url)
    image.src = url
  } catch (error) {
    image.alt = 'Gagal memuat stiker'
    setStickerPickerStatus(error instanceof Error ? error.message : 'Stiker gagal dimuat.')
  }
}

function registerSentSticker(result) {
  if (!result?.entry || !result.messageId) return
  stickerAudioByMessage.set(result.messageId, result.entry)
  const messageElement = document.getElementById(result.messageId)
  const card = messageElement?.querySelector('.media-card')
  if (!card) return
  card.dataset.audioStickerId = result.entry.id
  const image = card.querySelector('.media-preview')
  if (!(image instanceof HTMLImageElement)) {
    card.querySelector('.media-download')?.click()
    return
  }
  if (result.entry.hasAudio) attachStickerAudio(card, image, `/api/stickers/${encodeURIComponent(result.entry.id)}/audio`)
  if (result.entry.kind === 'animated' || result.entry.kind === 'audio') observeStickerAnimation(image)
}

function sendStickerFromHistory(sticker) {
  if (stickerUploadInProgress || stickerSendInProgress) return
  stickerSendInProgress = true
  setStickerPickerStatus('Mengirim stiker...')
  sock.timeout(30000).emit('sendStickerFromHistory', sticker.id, (timeoutError, result) => {
    stickerSendInProgress = false
    if (timeoutError || !result?.ok) {
      setStickerPickerStatus(result?.error || 'Stiker gagal dikirim. Coba lagi.')
      return
    }
    registerSentSticker(result)
    setStickerPickerStatus('')
    closeStickerPicker()
  })
}

function getUploadMimeType(file) {
  if (file.type) return file.type
  const extension = file.name.split('.').pop()?.toLowerCase()
  const mimeTypes = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    webm: 'video/webm',
    '3gp': 'video/3gpp'
  }
  return mimeTypes[extension] || ''
}

async function createStickerFromFile(file) {
  if (stickerUploadInProgress || stickerSendInProgress) return
  const mimeType = getUploadMimeType(file)
  const supportedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp']
  if (!supportedTypes.includes(mimeType)) {
    setStickerPickerStatus('Pilih gambar, GIF, atau video yang didukung.')
    return
  }
  if (file.size > 20 * 1024 * 1024) {
    setStickerPickerStatus('Ukuran file maksimal 20 MB.')
    return
  }

  stickerUploadInProgress = true
  setStickerPickerStatus('Membuat dan mengirim stiker...')
  try {
    const data = new Uint8Array(await file.arrayBuffer())
    sock.timeout(120000).emit('createSticker', {
      data,
      mimeType,
      fileName: file.name
    }, (timeoutError, result) => {
      stickerUploadInProgress = false
      if (timeoutError || !result?.ok) {
        setStickerPickerStatus(result?.error || 'Stiker gagal dibuat. Coba lagi.')
        return
      }
      stickerHistory = [result.entry, ...stickerHistory.filter((entry) => entry.id !== result.entry.id)]
      stickerFilter = 'all'
      document.querySelectorAll('[data-sticker-filter]').forEach((tab) => {
        const selected = tab.dataset.stickerFilter === stickerFilter
        tab.classList.toggle('active', selected)
        tab.setAttribute('aria-selected', String(selected))
      })
      registerSentSticker(result)
      renderStickerHistory()
      setStickerPickerStatus('')
    })
  } catch (error) {
    stickerUploadInProgress = false
    setStickerPickerStatus(error instanceof Error ? error.message : 'File gagal dibaca.')
  }
}

function closeStickerPicker() {
  const picker = document.getElementById('stickerPicker')
  const button = document.getElementById('stickerButton')
  picker?.classList.add('d-none')
  button?.setAttribute('aria-expanded', 'false')
  refreshStickerPlayback()
}

function toggleStickerPicker() {
  const picker = document.getElementById('stickerPicker')
  const button = document.getElementById('stickerButton')
  if (!picker || !button) return
  const isOpening = picker.classList.contains('d-none')
  picker.classList.toggle('d-none', !isOpening)
  button.setAttribute('aria-expanded', String(isOpening))
  if (isOpening) {
    setStickerPickerStatus('')
    if (!stickerHistory.length) loadStickerHistory()
    else renderStickerHistory()
  } else refreshStickerPlayback()
}

async function toReaction(chat) {
  const thisMessage = getMessageContent(chat.message)?.reactionMessage
  const participant = chat.key?.participant || chat.key?.remoteJid
  const thisReacts = document.getElementById(`${thisMessage?.key?.id}reaction`)
  const prevReact = document.getElementById(`${thisMessage?.key?.id}${participant.split('@')[0]}react`) || undefined
  const newReact = document.createElement('p')

  if (!thisReacts || !thisMessage?.text) return;

  newReact.id = `${thisMessage?.key?.id}${participant.split('@')[0]}react`
  newReact.innerHTML = `${thisMessage?.text}`
  newReact.classList.add('new')

  if (prevReact) prevReact.remove()
  if (thisReacts.querySelectorAll('p').length > 0 || prevReact) newReact.classList.add('new')

  thisReacts.classList.remove('d-none')
  thisReacts.appendChild(newReact)
}

sock.on('userChat', async (userc) => {
  if (!Array.isArray(userc)) return
  for (const chat of userc) {
    if (chat.key?.id) activeMessagesById.set(chat.key.id, chat)
  }
  if (document.querySelector('.sendChat').querySelector('.btn').classList.contains('animateSend')) {
    document.querySelector('.sendChat').querySelector('.btn').classList.remove('animateSend')
    setTimeout(() => {
      document.querySelector('.sendChat').querySelector('.btn').classList.add('animateSendB')
      setTimeout(() => {
        document.querySelector('.sendChat').querySelector('.btn').classList.remove('animateSendB')
      }, 500);
    }, 5);
  };
  if (isFirst) {
    for (const chat of userc) {
      const chatType = getContentType(chat.message || undefined)
      if (chatType === 'reactionMessage') toReaction(chat)
        else chats.appendChild(toChat(chat))
    }
    setTimeout(() => {
      chats.scrollTop = chats.scrollHeight
    }, 500);
  } else {
    for (const chat of userc) {
      const chatType = getContentType(chat.message || undefined)
      if (chatType === 'reactionMessage') toReaction(chat)
        else {
          const msg = toChat(chat)
          msg.classList.add('new')
          chats.appendChild(msg)
          chats.scrollTop = chats.scrollHeight
        }
    }
  }
  isFirst = false
})

function sendChat(message) {
  closeStickerPicker()
  sock.emit('sendChat', message)
  document.getElementById('sendChatInput').value = ''
  document.querySelector('.sendChat').querySelector('.btn').classList.add('animateSend')
}

document.getElementById('sendChatInput').addEventListener('keydown', (evn) => {
  const value = document.getElementById('sendChatInput').value
  if (value.trim().length > 0 && evn.key === 'Enter') {
    sendChat(value)
  };
})
document.querySelector('.sendChat').querySelector('.btn').addEventListener('click', () => {
  const value = document.getElementById('sendChatInput').value
  if (value.trim().length > 0) {
    sendChat(value)
  };
})
setInterval(() => {
  const value = document.getElementById('sendChatInput').value
  if (value.trim().length > 0) {
    document.querySelector('.sendChat').querySelector('.btn').classList.remove('deactive')
  } else {
    document.querySelector('.sendChat').querySelector('.btn').classList.add('deactive')
  }
}, 100);

async function closeChat() {
  closeStickerPicker()
  sock.emit('closeUserChat')
  refreshStickerPlayback()
  document.getElementById('chatList').querySelectorAll('.animate').forEach((a) => { a.classList.remove('animate') })
  document.getElementById('homePG').classList.remove('d-none')
  document.getElementById('chatUser').classList.add('hidden')
  setTimeout(() => {
    document.getElementById('chatUser').classList.remove('hidden')
    document.getElementById('chatUser').classList.add('d-none')
  }, 200);
}

document.querySelector('.backBtn').addEventListener('click', () => closeChat())
document.getElementById('stickerButton').addEventListener('click', toggleStickerPicker)
document.getElementById('closeStickerPicker').addEventListener('click', closeStickerPicker)
document.getElementById('stickerFileInput').addEventListener('change', (event) => {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (file) createStickerFromFile(file)
})
document.querySelectorAll('[data-sticker-filter]').forEach((tab) => {
  tab.addEventListener('click', () => {
    stickerFilter = tab.dataset.stickerFilter
    document.querySelectorAll('[data-sticker-filter]').forEach((otherTab) => {
      const selected = otherTab === tab
      otherTab.classList.toggle('active', selected)
      otherTab.setAttribute('aria-selected', String(selected))
    })
    renderStickerHistory()
  })
})
document.addEventListener('click', (event) => {
  const picker = document.getElementById('stickerPicker')
  const fileInput = document.getElementById('stickerFileInput')
  if (picker && !picker.classList.contains('d-none') &&
    !picker.contains(event.target) &&
    !document.getElementById('stickerButton').contains(event.target) &&
    event.target !== fileInput) {
    closeStickerPicker()
  }
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeStickerPicker()
})

const chatList = document.getElementById('chatList')
sock.on('chatPreview', async (list) => {
  const isFirst = chatList.innerHTML.toString().includes('center')
  const firstElmStr = (!isFirst) ? chatList.querySelector('div').innerHTML.toString() : ''
  const temp = `${chatList.innerHTML}`
  chatList.innerHTML = ''
  for (const chat of list) {
    tempData.user[chat.remote] = chat

    const thisElement = document.createElement('div')
    thisElement.onclick = () => { openChat(chat.remote) }
    thisElement.classList.add('chat')
    if (isFirst || (!temp.includes(chat.displayName))) thisElement.classList.add('animate');
    if (!isFirst && list[0].remote === chat.remote && !firstElmStr.includes(chat.displayName)) thisElement.classList.add('animateUpdate');
    if (!isFirst && list[0].remote === chat.remote && firstElmStr.includes(chat.displayName)) thisElement.classList.add('animateMsgUpdate');
    thisElement.innerHTML = `
        <img src="${chat.profile || './userpic.png'}" alt="${chat.displayName} Profile" />
        <div class="info">
          <h4>${chat.displayName}</h4>
          <p>${previewMessageParser(chat.lastChat)}</p>
        </div>
        <div class="time">
          <p>${timeParser(chat.timestamp)}</p>
        </div>
    `
    if (isFirst) await new Promise((resolve) => setTimeout(() => resolve(), 50))
    chatList.appendChild(thisElement)
    // await new Promise((resolve) => setTimeout(() => resolve(), 500))
  }
})
