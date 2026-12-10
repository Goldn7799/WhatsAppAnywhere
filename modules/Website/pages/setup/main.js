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

import '/socket.io/socket.io.js'

const sock = io()
const token = localStorage.getItem('token')
const qrImage = document.getElementById('qrCode')
const qrPlaceholder = document.getElementById('qrPlaceholder')
const pairingStatus = document.getElementById('pairingStatus')
let statusPoll

function requestPairingStatus() {
  if (token) sock.emit('getWhatsAppQR', token)
}

sock.on('whatsappQR', ({ authorized, linked, qr }) => {
  if (!authorized) {
    window.location.replace('/login')
    return
  }

  if (linked) {
    clearInterval(statusPoll)
    window.location.replace('/home')
    return
  }

  pairingStatus.classList.remove('success')
  if (qr) {
    qrImage.src = qr
    qrImage.hidden = false
    qrPlaceholder.hidden = true
    pairingStatus.textContent = 'Pindai QR code menggunakan WhatsApp.'
  } else {
    qrImage.hidden = true
    qrPlaceholder.hidden = false
    pairingStatus.textContent = 'Menunggu QR code dari WhatsApp...'
  }
})

sock.on('connect', requestPairingStatus)
if (!token) {
  window.location.replace('/login')
} else {
  requestPairingStatus()
  statusPoll = setInterval(requestPairingStatus, 3000)
}

