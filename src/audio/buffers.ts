export function extractSlice(source: AudioBuffer, startSec: number, durSec: number): AudioBuffer {
  const sampleRate = source.sampleRate
  const start = Math.max(0, Math.floor(startSec * sampleRate))
  const length = Math.max(1, Math.floor(durSec * sampleRate))
  const out = new AudioBuffer({
    length,
    numberOfChannels: source.numberOfChannels,
    sampleRate,
  })
  for (let c = 0; c < source.numberOfChannels; c++) {
    const src = source.getChannelData(c)
    const dst = out.getChannelData(c)
    for (let i = 0; i < length; i++) {
      const j = start + i
      dst[i] = j < src.length ? src[j] : 0
    }
  }
  return out
}

export function copyAudioBuffer(buffer: AudioBuffer): AudioBuffer {
  const out = new AudioBuffer({
    length: buffer.length,
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate,
  })
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.getChannelData(c).set(buffer.getChannelData(c))
  }
  return out
}

export function trimBuffer(buffer: AudioBuffer, seconds: number): AudioBuffer {
  if (buffer.duration <= seconds + 0.001) return buffer
  return extractSlice(buffer, 0, seconds)
}

/** Dictionary form, then the older 3-argument form Safari still expects. */
export function createOffline(channels: number, length: number, sampleRate: number): OfflineAudioContext {
  try {
    return new OfflineAudioContext({ numberOfChannels: channels, length, sampleRate })
  } catch {
    return new OfflineAudioContext(channels, length, sampleRate)
  }
}

export async function matchRate(buffer: AudioBuffer, sampleRate: number): Promise<AudioBuffer> {
  if (buffer.sampleRate === sampleRate) return buffer
  const length = Math.max(1, Math.round(buffer.duration * sampleRate))
  const offline = createOffline(buffer.numberOfChannels, length, sampleRate)
  const src = offline.createBufferSource()
  src.buffer = buffer
  src.connect(offline.destination)
  src.start(0)
  return offline.startRendering()
}
