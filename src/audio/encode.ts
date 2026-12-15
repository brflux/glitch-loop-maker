function writeString(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
}

function copyBytes(bytes: Uint8Array): BlobPart {
  const buffer = new ArrayBuffer(bytes.byteLength)
  const copy = new Uint8Array(buffer)
  copy.set(bytes)
  return copy
}

function floatTo16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const sample = Math.max(-1, Math.min(1, input[i]))
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff)
  }
  return out
}

export function encodeWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const frames = buffer.length
  const block = channels * 2
  const dataSize = frames * block
  const arrayBuffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(arrayBuffer)
  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(view, 8, 'WAVE')
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * block, true)
  view.setUint16(32, block, true)
  view.setUint16(34, 16, true)
  writeString(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  const data: Float32Array[] = []
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c))
  let offset = 44
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = Math.max(-1, Math.min(1, data[c][i]))
      view.setInt16(offset, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true)
      offset += 2
    }
  }
  return new Blob([arrayBuffer], { type: 'audio/wav' })
}

export async function encodeMp3(
  buffer: AudioBuffer,
  onProgress?: (ratio: number) => void,
): Promise<Blob> {
  const { Mp3Encoder } = await import('@breezystack/lamejs')
  const left = floatTo16(buffer.getChannelData(0))
  const right = buffer.numberOfChannels > 1 ? floatTo16(buffer.getChannelData(1)) : left
  let encoder: InstanceType<typeof Mp3Encoder>
  try {
    encoder = new Mp3Encoder(2, buffer.sampleRate, 192)
  } catch {
    throw new Error('This sample rate cannot be encoded as MP3.')
  }
  const parts: BlobPart[] = []
  const block = 1152
  for (let i = 0; i < left.length; i += block) {
    const end = Math.min(left.length, i + block)
    const l = left.subarray(i, end)
    const r = right.subarray(i, end)
    const chunk = encoder.encodeBuffer(l, r)
    if (chunk.length) parts.push(copyBytes(chunk))
    if (onProgress && i % (block * 48) === 0) {
      onProgress(i / left.length)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  const tail = encoder.flush()
  if (tail.length) parts.push(copyBytes(tail))
  onProgress?.(1)
  if (parts.length === 0) throw new Error('MP3 encoder produced an empty file.')
  return new Blob(parts, { type: 'audio/mpeg' })
}
