import type { CaptureSelection } from '../../shared/types'

const displayId = Number(new URLSearchParams(location.search).get('displayId') ?? '0')

const mask = document.getElementById('mask') as HTMLDivElement
const box = document.getElementById('selection') as HTMLDivElement
const sizeLabel = document.getElementById('size') as HTMLSpanElement

let dragging = false
let startX = 0
let startY = 0

function drawBox(x: number, y: number, w: number, h: number): void {
  box.hidden = false
  box.style.left = `${x}px`
  box.style.top = `${y}px`
  box.style.width = `${w}px`
  box.style.height = `${h}px`
  sizeLabel.textContent = `${Math.round(w)} × ${Math.round(h)}`
}

function cancel(): void {
  window.api.capture.cancel()
}

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return
  dragging = true
  startX = event.clientX
  startY = event.clientY
  mask.style.display = 'none'
  drawBox(startX, startY, 0, 0)
})

window.addEventListener('mousemove', (event) => {
  if (!dragging) return
  const x = Math.min(event.clientX, startX)
  const y = Math.min(event.clientY, startY)
  drawBox(x, y, Math.abs(event.clientX - startX), Math.abs(event.clientY - startY))
})

window.addEventListener('mouseup', (event) => {
  if (!dragging) return
  dragging = false

  const x = Math.min(event.clientX, startX)
  const y = Math.min(event.clientY, startY)
  const w = Math.abs(event.clientX - startX)
  const h = Math.abs(event.clientY - startY)

  if (w < 4 || h < 4) {
    cancel()
    return
  }

  const payload: CaptureSelection = { displayId, rect: { x, y, w, h } }
  window.api.capture.select(payload)
})

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') cancel()
})

window.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  cancel()
})
