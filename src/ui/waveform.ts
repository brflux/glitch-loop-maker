import type { Op } from '../types'

export interface WaveHandlers {
  onGestureStart: () => void
  onRegion: (start: number, end: number, commit: boolean) => void
}

interface Drag {
  mode: 'start' | 'end' | 'move' | 'draw'
  origin: number
  regionStart: number
  regionEnd: number
  moved: boolean
}

export class WaveformView {
  private sctx: CanvasRenderingContext2D
  private pctx: CanvasRenderingContext2D
  private buffer: AudioBuffer | null = null
  private peaks: { min: Float32Array; max: Float32Array } | null = null
  private peakWidth = 0
  private regionStart = 0
  private regionEnd = 0
  private ops: Op[] = []
  private colors: string[] = []
  private dragging: Drag | null = null
  private width = 1
  private height = 1
  private dpr = 1

  constructor(
    private readonly staticCanvas: HTMLCanvasElement,
    private readonly playCanvas: HTMLCanvasElement,
    private readonly handlers: WaveHandlers,
  ) {
    const sctx = staticCanvas.getContext('2d')
    const pctx = playCanvas.getContext('2d')
    if (!sctx || !pctx) throw new Error('Canvas is unavailable.')
    this.sctx = sctx
    this.pctx = pctx
    const wrap = staticCanvas.parentElement
    if (wrap) {
      const observer = new ResizeObserver(() => this.resize())
      observer.observe(wrap)
    }
    this.resize()
    playCanvas.addEventListener('pointerdown', (event) => this.onDown(event), { passive: false })
    playCanvas.addEventListener('pointermove', (event) => this.onMove(event))
    playCanvas.addEventListener('pointerup', (event) => this.onUp(event))
    playCanvas.addEventListener('pointercancel', (event) => this.onUp(event))
  }

  setBuffer(buffer: AudioBuffer | null): void {
    this.buffer = buffer
    this.peaks = null
    this.peakWidth = 0
    this.drawStatic()
  }

  setRegion(start: number, end: number): void {
    if (this.dragging) return
    this.regionStart = start
    this.regionEnd = end
    this.drawStatic()
  }

  setSteps(ops: Op[], colors: string[]): void {
    this.ops = ops
    this.colors = colors
    this.drawStatic()
  }

  setPlayhead(time: number, playing: boolean): void {
    const ctx = this.pctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    if (!playing || !this.buffer || this.buffer.duration <= 0) return
    const x = (time / this.buffer.duration) * this.width
    ctx.strokeStyle = '#d6ff6b'
    ctx.lineWidth = 2
    ctx.shadowColor = 'rgba(214, 255, 107, 0.85)'
    ctx.shadowBlur = 8
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, this.height)
    ctx.stroke()
    ctx.shadowBlur = 0
  }

  private resize(): void {
    const wrap = this.staticCanvas.parentElement
    if (!wrap) return
    const rect = wrap.getBoundingClientRect()
    this.width = Math.max(1, rect.width)
    this.height = Math.max(1, rect.height)
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    for (const canvas of [this.staticCanvas, this.playCanvas]) {
      canvas.width = Math.floor(this.width * this.dpr)
      canvas.height = Math.floor(this.height * this.dpr)
    }
    this.drawStatic()
  }

  private ensurePeaks(): { min: Float32Array; max: Float32Array } | null {
    if (!this.buffer) return null
    const buckets = Math.max(300, Math.floor(this.width))
    if (this.peaks && this.peakWidth === buckets) return this.peaks
    const length = this.buffer.length
    const channels: Float32Array[] = []
    for (let c = 0; c < this.buffer.numberOfChannels; c++) channels.push(this.buffer.getChannelData(c))
    const min = new Float32Array(buckets)
    const max = new Float32Array(buckets)
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor((b * length) / buckets)
      const end = Math.max(start + 1, Math.floor(((b + 1) * length) / buckets))
      const stride = Math.max(1, Math.floor((end - start) / 96))
      let lo = 0
      let hi = 0
      for (let i = start; i < end; i += stride) {
        let value = 0
        for (const channel of channels) value += channel[i] ?? 0
        value /= channels.length
        if (value < lo) lo = value
        if (value > hi) hi = value
      }
      min[b] = lo
      max[b] = hi
    }
    this.peaks = { min, max }
    this.peakWidth = buckets
    return this.peaks
  }

  private drawStatic(): void {
    const ctx = this.sctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    const buffer = this.buffer
    const peaks = this.ensurePeaks()
    if (!buffer || !peaks || buffer.duration <= 0) return

    const mid = this.height * 0.48
    const amp = this.height * 0.4
    const duration = buffer.duration
    const x0 = (this.regionStart / duration) * this.width
    const x1 = (this.regionEnd / duration) * this.width

    ctx.strokeStyle = 'rgba(232, 214, 186, 0.28)'
    ctx.lineWidth = 1
    this.strokeWave(ctx, peaks, 0, this.width, mid, amp)

    ctx.fillStyle = 'rgba(240, 166, 58, 0.14)'
    ctx.fillRect(x0, 0, Math.max(1, x1 - x0), this.height)

    ctx.save()
    ctx.beginPath()
    ctx.rect(x0, 0, Math.max(1, x1 - x0), this.height)
    ctx.clip()
    ctx.strokeStyle = '#f3ddb6'
    ctx.lineWidth = 1.4
    this.strokeWave(ctx, peaks, Math.floor(x0), Math.ceil(x1), mid, amp)
    ctx.restore()

    const count = this.ops.length
    const regionDur = Math.max(0.001, this.regionEnd - this.regionStart)
    if (count > 0) {
      for (let i = 0; i < count; i++) {
        const sx = ((this.regionStart + (regionDur * i) / count) / duration) * this.width
        const sw = ((regionDur / count) / duration) * this.width
        ctx.strokeStyle = 'rgba(240, 166, 58, 0.22)'
        ctx.beginPath()
        ctx.moveTo(sx + 0.5, 8)
        ctx.lineTo(sx + 0.5, this.height - 10)
        ctx.stroke()
        ctx.fillStyle = this.colors[i] ?? '#888'
        ctx.globalAlpha = 0.9
        ctx.fillRect(sx, this.height - 6, Math.max(1, sw), 4)
        ctx.globalAlpha = 1
      }
    }

    ctx.fillStyle = '#f0a63a'
    ctx.fillRect(x0, 0, 2, this.height)
    ctx.fillRect(x1 - 2, 0, 2, this.height)
    this.grip(ctx, x0, 'start')
    this.grip(ctx, x1, 'end')
  }

  private strokeWave(
    ctx: CanvasRenderingContext2D,
    peaks: { min: Float32Array; max: Float32Array },
    from: number,
    to: number,
    mid: number,
    amp: number,
  ): void {
    ctx.beginPath()
    const start = Math.max(0, from)
    const end = Math.min(this.width, to)
    for (let x = start; x <= end; x++) {
      const idx = Math.min(peaks.min.length - 1, Math.floor((x / this.width) * peaks.min.length))
      ctx.moveTo(x + 0.5, mid - peaks.max[idx] * amp)
      ctx.lineTo(x + 0.5, mid - peaks.min[idx] * amp)
    }
    ctx.stroke()
  }

  private grip(ctx: CanvasRenderingContext2D, x: number, side: 'start' | 'end'): void {
    const y = this.height * 0.48
    const gx = side === 'start' ? x + 2 : x - 12
    ctx.fillStyle = '#f0a63a'
    ctx.fillRect(gx, y - 14, 10, 28)
    ctx.fillStyle = '#1a1208'
    for (let i = -1; i <= 1; i++) ctx.fillRect(gx + 3, y + i * 5, 4, 1.5)
  }

  private timeAt(x: number): number {
    if (!this.buffer || this.buffer.duration <= 0) return 0
    return Math.min(this.buffer.duration, Math.max(0, (x / this.width) * this.buffer.duration))
  }

  private hit(x: number): Drag['mode'] {
    if (!this.buffer) return 'draw'
    const duration = this.buffer.duration
    const startX = (this.regionStart / duration) * this.width
    const endX = (this.regionEnd / duration) * this.width
    const slop = this.width < 700 ? 28 : 14
    if (Math.abs(x - startX) < slop) return 'start'
    if (Math.abs(x - endX) < slop) return 'end'
    if (x > startX && x < endX) return 'move'
    return 'draw'
  }

  private onDown(event: PointerEvent): void {
    if (!this.buffer) return
    if (event.cancelable) event.preventDefault()
    try {
      this.playCanvas.setPointerCapture(event.pointerId)
    } catch {
      /* iOS can refuse capture; the drag still tracks pointermove. */
    }
    const x = this.localX(event)
    const mode = this.hit(x)
    this.dragging = {
      mode,
      origin: this.timeAt(x),
      regionStart: this.regionStart,
      regionEnd: this.regionEnd,
      moved: false,
    }
    this.handlers.onGestureStart()
  }

  private onMove(event: PointerEvent): void {
    const x = this.localX(event)
    if (!this.dragging) {
      const mode = this.hit(x)
      this.playCanvas.style.cursor = mode === 'move' ? 'grab' : mode === 'draw' ? 'crosshair' : 'ew-resize'
      return
    }
    this.dragging.moved = true
    this.playCanvas.style.cursor = this.dragging.mode === 'move' ? 'grabbing' : 'ew-resize'
    this.applyDrag(x, false, this.dragging)
  }

  private onUp(event: PointerEvent): void {
    if (!this.dragging) return
    const drag = this.dragging
    this.dragging = null
    const x = this.localX(event)
    if (!drag.moved) {
      this.regionStart = drag.regionStart
      this.regionEnd = drag.regionEnd
      this.drawStatic()
      this.handlers.onRegion(this.regionStart, this.regionEnd, true)
      return
    }
    this.applyDrag(x, true, drag)
  }

  private applyDrag(x: number, commit: boolean, drag: Drag | null): void {
    const buffer = this.buffer
    if (!drag || !buffer) return
    const time = this.timeAt(x)
    const duration = buffer.duration
    const min = Math.min(0.08, duration)
    let start = drag.regionStart
    let end = drag.regionEnd
    if (drag.mode === 'start') {
      start = Math.min(time, end - min)
    } else if (drag.mode === 'end') {
      end = Math.max(time, start + min)
    } else if (drag.mode === 'move') {
      const length = drag.regionEnd - drag.regionStart
      const delta = time - drag.origin
      start = drag.regionStart + delta
      end = start + length
      if (start < 0) {
        start = 0
        end = length
      }
      if (end > duration) {
        end = duration
        start = duration - length
      }
    } else {
      start = Math.min(drag.origin, time)
      end = Math.max(drag.origin, time)
      if (end - start < min) end = Math.min(duration, start + min)
    }
    start = Math.max(0, start)
    end = Math.min(duration, end)
    this.regionStart = start
    this.regionEnd = end
    this.drawStatic()
    this.handlers.onRegion(start, end, commit)
  }

  private localX(event: PointerEvent): number {
    const rect = this.playCanvas.getBoundingClientRect()
    return event.clientX - rect.left
  }
}
