function hashNoise(index: number): number {
  let x = (Math.imul(index, 1664525) + 1013904223) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  return (((x ^ (x >>> 15)) >>> 0) / 4294967296) * 2 - 1
}

function highpass(data: Float32Array, sampleRate: number, freq: number): void {
  const dt = 1 / sampleRate
  const rc = 1 / (2 * Math.PI * freq)
  const alpha = rc / (rc + dt)
  let prevY = 0
  let prevX = data[0] ?? 0
  for (let i = 0; i < data.length; i++) {
    const x = data[i]
    const y = alpha * (prevY + x - prevX)
    prevY = y
    prevX = x
    data[i] = y
  }
}

/** A short 2-bar lo-fi beat at the given BPM, used as a starting loop. */
export function makeDemo(sampleRate: number, bpm = 90): AudioBuffer {
  const beat = 60 / bpm
  const duration = beat * 8
  const length = Math.max(1, Math.floor(duration * sampleRate))
  const buffer = new AudioBuffer({ length, numberOfChannels: 2, sampleRate })
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  const bassNotes = [55, 55, 65.41, 55, 49, 55, 41.2, 55]
  const kickAt = [0, 2, 4, 6].map((b) => b * beat)
  const snareAt = [1, 3, 5, 7].map((b) => b * beat)
  const stabAt = [0, 4].map((b) => b * beat)

  let kickPhase = 0
  let kickSlot = -1

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    const beatIndex = Math.min(7, Math.floor(t / beat))
    const beatT = t - beatIndex * beat
    let l = 0
    let r = 0

    const bassEnv = Math.exp(-beatT * 3.5)
    const bass = Math.tanh(Math.sin(2 * Math.PI * bassNotes[beatIndex] * t) * 1.7) * bassEnv * 0.36
    l += bass
    r += bass

    let slot = -1
    for (let k = 0; k < kickAt.length; k++) {
      if (t >= kickAt[k] && t < kickAt[k] + 0.22) slot = k
    }
    if (slot !== kickSlot) {
      kickPhase = 0
      kickSlot = slot
    }
    if (slot >= 0) {
      const kt = t - kickAt[slot]
      const freq = 168 * Math.pow(46 / 168, kt / 0.22)
      kickPhase += (2 * Math.PI * freq) / sampleRate
      const env = Math.exp(-kt * 14)
      const kick = Math.sin(kickPhase) * env * 0.95
      l += kick
      r += kick
    }

    for (const snareTime of snareAt) {
      const st = t - snareTime
      if (st < 0 || st > 0.18) continue
      const env = Math.exp(-st * 20)
      const noise = hashNoise(i + 11)
      const tone = Math.sin(2 * Math.PI * 188 * st) * Math.exp(-st * 28)
      const snare = (noise * 0.62 + tone * 0.38) * env * 0.55
      l += snare
      r += snare * 0.92
    }

    const hatGrid = beat / 2
    const hatIndex = Math.floor(t / hatGrid)
    const hatT = t - hatIndex * hatGrid
    if (hatT >= 0 && hatT < 0.04) {
      const env = Math.exp(-hatT * 86)
      const accent = hatIndex % 2 === 1 ? 0.18 : 0.1
      l += hashNoise(i + hatIndex * 19) * env * accent * 0.75
      r += hashNoise(i + 7 + hatIndex * 19) * env * accent
    }

    for (const stabTime of stabAt) {
      const st = t - stabTime
      if (st < 0 || st > 0.42) continue
      const env = Math.exp(-st * 6.5)
      let chord = 0
      for (const freq of [220, 261.63, 329.63]) {
        chord += Math.sin(2 * Math.PI * freq * st)
      }
      chord = Math.tanh(chord * 0.7) * env * 0.16
      const wide = Math.sin(2 * Math.PI * 221.2 * st) * env * 0.05
      l += chord
      r += chord + wide
    }

    l += hashNoise(i) * 0.01
    r += hashNoise(i + 101) * 0.01
    left[i] = Math.tanh(l * 1.25)
    right[i] = Math.tanh(r * 1.25)
  }

  highpass(left, sampleRate, 32)
  highpass(right, sampleRate, 32)

  let peak = 0
  for (let i = 0; i < length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]))
  }
  const gain = peak > 0 ? 0.84 / peak : 1
  for (let i = 0; i < length; i++) {
    left[i] *= gain
    right[i] *= gain
  }
  return buffer
}
