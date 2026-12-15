const MAX_SECONDS = 90

export class MicRecorder {
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private mute: GainNode | null = null
  private chunks: Float32Array[] = []
  private sampleRate = 48000
  private started = 0
  private timer = 0
  recording = false
  onLevel: (rms: number) => void = () => {}
  onTick: (seconds: number) => void = () => {}
  onAutoStop: (buffer: AudioBuffer) => void = () => {}

  constructor(
    private readonly ctx: AudioContext,
    private readonly monitor: GainNode,
  ) {
    this.monitor.gain.value = 0
  }

  setMonitor(on: boolean): void {
    this.monitor.gain.setTargetAtTime(on ? 0.85 : 0, this.ctx.currentTime, 0.02)
  }

  async start(): Promise<void> {
    if (this.recording) return
    if (typeof this.ctx.createScriptProcessor !== 'function') {
      throw new Error('This browser cannot record audio in the page.')
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    }
    this.stream = stream
    this.chunks = []
    this.sampleRate = this.ctx.sampleRate
    this.source = this.ctx.createMediaStreamSource(stream)
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1)
    this.mute = this.ctx.createGain()
    this.mute.gain.value = 0
    this.processor.onaudioprocess = (event) => {
      if (!this.recording) return
      const input = event.inputBuffer.getChannelData(0)
      this.chunks.push(new Float32Array(input))
      let sum = 0
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i]
      this.onLevel(Math.sqrt(sum / input.length))
      const frames = this.chunks.reduce((n, chunk) => n + chunk.length, 0)
      if (frames >= this.sampleRate * MAX_SECONDS) {
        const buffer = this.finish()
        if (buffer) this.onAutoStop(buffer)
      }
    }
    this.source.connect(this.processor)
    this.processor.connect(this.mute)
    this.mute.connect(this.ctx.destination)
    this.source.connect(this.monitor)
    this.recording = true
    this.started = performance.now()
    this.timer = window.setInterval(() => {
      this.onTick((performance.now() - this.started) / 1000)
    }, 100)
  }

  stop(): AudioBuffer | null {
    return this.finish()
  }

  private finish(): AudioBuffer | null {
    window.clearInterval(this.timer)
    const wasRecording = this.recording
    this.recording = false
    this.processor?.disconnect()
    this.source?.disconnect()
    this.mute?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    this.processor = null
    this.source = null
    this.mute = null
    this.stream = null
    if (!wasRecording && this.chunks.length === 0) return null
    const total = this.chunks.reduce((n, chunk) => n + chunk.length, 0)
    if (total < 8) {
      this.chunks = []
      return null
    }
    const data = new Float32Array(total)
    let offset = 0
    for (const chunk of this.chunks) {
      data.set(chunk, offset)
      offset += chunk.length
    }
    this.chunks = []
    const buffer = new AudioBuffer({
      length: data.length,
      numberOfChannels: 1,
      sampleRate: this.sampleRate,
    })
    buffer.getChannelData(0).set(data)
    return buffer
  }
}
