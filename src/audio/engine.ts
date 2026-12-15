export class Engine {
  readonly ctx: AudioContext
  private readonly master: GainNode
  private current: AudioBufferSourceNode | null = null
  private currentGain: GainNode | null = null
  cycle: AudioBuffer | null = null
  playing = false
  private startedAt = 0
  private unlocked = false

  constructor() {
    const AudioCtor = window.AudioContext
    this.ctx = new AudioCtor()
    this.master = this.ctx.createGain()
    this.master.gain.value = 0.85
    this.master.connect(this.ctx.destination)
  }

  /** Call from a tap. iOS stays silent until a sound is started inside the gesture. */
  unlock(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    if (this.unlocked) return
    this.unlocked = true
    const buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate)
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.connect(this.ctx.destination)
    try {
      src.start()
    } catch {
      this.unlocked = false
    }
  }

  async resume(): Promise<void> {
    this.unlock()
    if (this.ctx.state !== 'running') await this.ctx.resume()
  }

  setVolume(value: number): void {
    const gain = Math.max(0, Math.min(1, value))
    this.master.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.015)
  }

  position(): number {
    if (!this.playing || !this.cycle) return 0
    const dur = this.cycle.duration
    if (dur <= 0) return 0
    const elapsed = this.ctx.currentTime - this.startedAt
    return ((elapsed % dur) + dur) % dur
  }

  setCycle(next: AudioBuffer): void {
    const previous = this.cycle
    this.cycle = next
    if (!this.playing || !this.current || !previous) return
    const now = this.ctx.currentTime
    const prevDur = previous.duration || next.duration
    const pos = ((now - this.startedAt) % prevDur + prevDur) % prevDur
    const mapped = Math.min(Math.max(0, next.duration - 0.001), pos * (next.duration / prevDur))
    this.spawn(now, mapped, true)
  }

  async play(): Promise<void> {
    await this.resume()
    if (!this.cycle || this.playing) return
    this.spawn(this.ctx.currentTime, 0, false)
    this.playing = true
  }

  stop(): void {
    const now = this.ctx.currentTime
    this.release(this.currentGain, now, 0.02)
    if (this.current) {
      try {
        this.current.stop(now + 0.03)
      } catch {
        /* already stopped */
      }
    }
    this.current = null
    this.currentGain = null
    this.playing = false
  }

  private spawn(when: number, offset: number, crossfade: boolean): void {
    if (!this.cycle) return
    const src = this.ctx.createBufferSource()
    src.buffer = this.cycle
    src.loop = true
    const gain = this.ctx.createGain()
    src.connect(gain)
    gain.connect(this.master)
    if (crossfade) {
      gain.gain.setValueAtTime(0, when)
      gain.gain.linearRampToValueAtTime(1, when + 0.012)
      this.release(this.currentGain, when, 0.012)
      if (this.current) {
        try {
          this.current.stop(when + 0.02)
        } catch {
          /* already stopped */
        }
      }
    } else {
      gain.gain.setValueAtTime(1, when)
    }
    const safeOffset = Math.min(Math.max(0, offset), Math.max(0, this.cycle.duration - 0.001))
    src.start(when, safeOffset)
    src.onended = () => {
      if (this.current === src) this.playing = false
    }
    this.current = src
    this.currentGain = gain
    this.startedAt = when - safeOffset
  }

  private release(gain: GainNode | null, when: number, dur: number): void {
    if (!gain) return
    gain.gain.cancelScheduledValues(when)
    gain.gain.setValueAtTime(1, when)
    gain.gain.linearRampToValueAtTime(0, when + dur)
  }
}
