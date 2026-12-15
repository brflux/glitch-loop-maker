const MAX_SECONDS = 90

function isAppleTouch(): boolean {
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/.test(ua)) return true
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

export class MicRecorder {
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private analyser: AnalyserNode | null = null
  private mute: GainNode | null = null
  private media: MediaRecorder | null = null
  private mediaChunks: Blob[] = []
  private chunks: Float32Array[] = []
  private sampleRate = 48000
  private started = 0
  private timer = 0
  private levelTimer = 0
  private capTimer = 0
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
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot use the microphone.')
    }
    // Invoked immediately so iOS still treats this as the tap that asked for the mic.
    const request = navigator.mediaDevices.getUserMedia({ audio: true })
    const stream = await request
    this.stream = stream
    this.sampleRate = this.ctx.sampleRate
    this.started = performance.now()
    this.recording = true
    this.source = this.ctx.createMediaStreamSource(stream)
    this.source.connect(this.monitor)
    try {
      if (isAppleTouch() && typeof MediaRecorder !== 'undefined') this.startMedia(stream)
      else this.startProcessor()
    } catch (error) {
      this.recording = false
      this.teardown()
      throw error
    }
    this.timer = window.setInterval(() => {
      this.onTick((performance.now() - this.started) / 1000)
    }, 100)
    this.capTimer = window.setTimeout(() => {
      void this.stop().then((buffer) => {
        if (buffer) this.onAutoStop(buffer)
      })
    }, MAX_SECONDS * 1000)
  }

  async stop(): Promise<AudioBuffer | null> {
    window.clearInterval(this.timer)
    window.clearTimeout(this.capTimer)
    window.clearInterval(this.levelTimer)
    const media = this.media
    if (media && media.state !== 'inactive') {
      const chunks = this.mediaChunks
      const done = new Promise<Blob>((resolve) => {
        media.onstop = () => resolve(new Blob(chunks, { type: media.mimeType || 'audio/mp4' }))
      })
      this.recording = false
      media.stop()
      const blob = await done
      this.teardown()
      if (blob.size < 32) return null
      const raw = await blob.arrayBuffer()
      return this.ctx.decodeAudioData(raw.slice(0))
    }
    return this.finishProcessor()
  }

  private startProcessor(): void {
    if (typeof this.ctx.createScriptProcessor !== 'function') {
      throw new Error('This browser cannot record audio in the page.')
    }
    this.chunks = []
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
    }
    this.source?.connect(this.processor)
    this.processor.connect(this.mute)
    this.mute.connect(this.ctx.destination)
  }

  private startMedia(stream: MediaStream): void {
    this.mediaChunks = []
    const options: MediaRecorderOptions = {}
    if (MediaRecorder.isTypeSupported('audio/mp4')) options.mimeType = 'audio/mp4'
    else if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) options.mimeType = 'audio/webm;codecs=opus'
    this.media = new MediaRecorder(stream, options)
    this.media.ondataavailable = (event) => {
      if (event.data.size > 0) this.mediaChunks.push(event.data)
    }
    this.media.start()
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 512
    this.source?.connect(this.analyser)
    this.mute = this.ctx.createGain()
    this.mute.gain.value = 0
    this.analyser.connect(this.mute)
    this.mute.connect(this.ctx.destination)
    const data = new Uint8Array(this.analyser.fftSize)
    this.levelTimer = window.setInterval(() => {
      if (!this.analyser) return
      this.analyser.getByteTimeDomainData(data)
      let sum = 0
      for (let i = 0; i < data.length; i++) {
        const sample = (data[i] - 128) / 128
        sum += sample * sample
      }
      this.onLevel(Math.sqrt(sum / data.length))
    }, 50)
  }

  private finishProcessor(): AudioBuffer | null {
    const wasRecording = this.recording
    this.recording = false
    this.teardown()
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

  private teardown(): void {
    this.processor?.disconnect()
    this.analyser?.disconnect()
    this.source?.disconnect()
    this.mute?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    this.processor = null
    this.analyser = null
    this.source = null
    this.mute = null
    this.stream = null
    this.media = null
  }
}
