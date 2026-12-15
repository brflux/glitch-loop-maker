import { copyAudioBuffer, extractSlice } from './buffers'
import { mulberry32 } from '../rng'
import type { Step } from '../types'
import { clamp } from '../util'

export interface CycleRequest {
  source: AudioBuffer
  regionStart: number
  regionEnd: number
  steps: Step[]
  wet: number
}

const distortCurves = new Map<number, Float32Array>()

function distortCurve(drive: number): Float32Array {
  const key = Math.round(clamp(drive, 0, 1) * 40)
  const cached = distortCurves.get(key)
  if (cached) return cached
  const n = 2049
  const curve = new Float32Array(n)
  const amount = 1 + (key / 40) * 48
  const norm = Math.tanh(amount)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(amount * x) / norm
  }
  distortCurves.set(key, curve)
  return curve
}

function reverseBuffer(slice: AudioBuffer): AudioBuffer {
  const out = copyAudioBuffer(slice)
  for (let c = 0; c < out.numberOfChannels; c++) out.getChannelData(c).reverse()
  return out
}

function stutterBuffer(slice: AudioBuffer, repeats: number): AudioBuffer {
  const reps = clamp(Math.round(repeats), 2, 8)
  const out = copyAudioBuffer(slice)
  const chunk = Math.max(1, Math.floor(slice.length / reps))
  const fade = Math.min(24, Math.floor(chunk / 8))
  for (let c = 0; c < out.numberOfChannels; c++) {
    const src = slice.getChannelData(c)
    const dst = out.getChannelData(c)
    dst.fill(0)
    for (let r = 0; r < reps; r++) {
      const offset = r * chunk
      const len = Math.min(chunk, dst.length - offset)
      for (let i = 0; i < len; i++) {
        let env = 1
        if (fade > 0 && i < fade) env = i / fade
        else if (fade > 0 && i > len - fade) env = Math.max(0, (len - i) / fade)
        dst[offset + i] = src[i] * env
      }
    }
  }
  return out
}

function bitcrushBuffer(slice: AudioBuffer, bits: number, downsample: number): AudioBuffer {
  const out = copyAudioBuffer(slice)
  const levels = 2 ** clamp(Math.round(bits), 2, 16)
  const hold = clamp(Math.round(downsample), 1, 64)
  for (let c = 0; c < out.numberOfChannels; c++) {
    const data = out.getChannelData(c)
    let held = 0
    for (let i = 0; i < data.length; i++) {
      if (i % hold === 0) {
        held = clamp(Math.round(data[i] * levels) / levels, -1, 1)
      }
      data[i] = held
    }
  }
  return out
}

function shuffle(count: number, rng: () => number): number[] {
  const order = Array.from({ length: count }, (_, i) => i)
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const swap = order[i]
    order[i] = order[j]
    order[j] = swap
  }
  return order
}

function scatterBuffer(slice: AudioBuffer, step: Step): AudioBuffer {
  const grain = clamp(Math.floor((step.grainMs / 1000) * slice.sampleRate), 16, Math.max(16, slice.length))
  const grains = Math.max(1, Math.floor(slice.length / grain))
  const rng = mulberry32(step.salt >>> 0)
  const order = shuffle(grains, rng)
  const pitches = [0, 0, 0, -12, -7, 5, 7, 12]
  const out = copyAudioBuffer(slice)
  for (let c = 0; c < slice.numberOfChannels; c++) {
    const src = slice.getChannelData(c)
    const dst = out.getChannelData(c)
    dst.fill(0)
    for (let g = 0; g < grains; g++) {
      const semi = pitches[Math.floor(rng() * pitches.length)]
      const rate = 2 ** (semi / 12)
      const from = order[g] * grain
      const to = g * grain
      const fade = Math.min(32, Math.floor(grain / 5))
      for (let i = 0; i < grain && to + i < dst.length; i++) {
        const pos = (i * rate) % grain
        const i0 = Math.floor(pos)
        const i1 = (i0 + 1) % grain
        const frac = pos - i0
        const sample = src[from + i0] * (1 - frac) + src[from + i1] * frac
        let env = 1
        if (fade > 0 && i < fade) env = i / fade
        else if (fade > 0 && i > grain - fade) env = Math.max(0, (grain - i) / fade)
        dst[to + i] = sample * env
      }
    }
    const tail = grains * grain
    for (let i = tail; i < dst.length; i++) dst[i] = src[i]
  }
  return out
}

interface PlayOpts {
  buffer: AudioBuffer
  t0: number
  dur: number
  dest: AudioNode
  rate?: number
  rateEnd?: number
  loop?: boolean
  shaper?: Float32Array
  filter?: { type: BiquadFilterType; startHz: number; endHz: number; q: number }
  duty?: number
  release?: number
  gain?: number
}

function envelope(
  param: AudioParam,
  t0: number,
  dur: number,
  amp: number,
  duty: number,
  release: number,
): void {
  const end = t0 + dur
  const attack = Math.min(0.0025, dur * 0.22)
  const dutyClamped = clamp(duty, 0.04, 1)
  const gate = dutyClamped >= 0.999 ? end : t0 + dur * dutyClamped
  const releaseLen =
    release > 0 ? Math.min(Math.max(0, gate - t0), Math.max(0.004, dur * release)) : Math.min(0.003, dur * 0.22)
  const attackEnd = Math.min(t0 + attack, Math.max(t0, gate - 0.0004))
  const releaseStart = Math.max(attackEnd, gate - releaseLen)
  const releaseEnd = Math.max(releaseStart, Math.min(end, gate))

  const events: number[] = []
  const push = (time: number) => {
    const prev = events.length ? events[events.length - 1] : -Infinity
    events.push(Math.max(time, prev + 0.0002))
  }
  push(t0)
  push(attackEnd)
  push(releaseStart)
  push(releaseEnd)
  if (end > releaseEnd) push(end)

  const values = [0, amp, amp, 0]
  if (events.length === 5) values.push(0)

  param.cancelScheduledValues(events[0])
  param.setValueAtTime(values[0], events[0])
  for (let i = 1; i < events.length; i++) {
    param.linearRampToValueAtTime(values[i] ?? 0, events[i])
  }
}

function playSlice(ctx: BaseAudioContext, opts: PlayOpts): void {
  const src = ctx.createBufferSource()
  src.buffer = opts.buffer
  const rate = opts.rate ?? 1
  src.playbackRate.setValueAtTime(rate, opts.t0)
  if (opts.rateEnd !== undefined) {
    src.playbackRate.linearRampToValueAtTime(Math.max(0.04, opts.rateEnd), opts.t0 + Math.max(opts.dur, 0.001))
  }
  if (opts.loop) src.loop = true

  let node: AudioNode = src
  if (opts.shaper) {
    const shaper = ctx.createWaveShaper()
    const curve = new Float32Array(opts.shaper.length)
    curve.set(opts.shaper)
    shaper.curve = curve
    shaper.oversample = 'none'
    node.connect(shaper)
    node = shaper
  }
  if (opts.filter) {
    const filter = ctx.createBiquadFilter()
    filter.type = opts.filter.type
    filter.Q.value = opts.filter.q
    const start = Math.max(40, opts.filter.startHz)
    const end = Math.max(40, opts.filter.endHz)
    filter.frequency.setValueAtTime(start, opts.t0)
    if (Math.abs(Math.log(end) - Math.log(start)) > 0.04) {
      filter.frequency.exponentialRampToValueAtTime(end, opts.t0 + Math.max(opts.dur, 0.001))
    }
    node.connect(filter)
    node = filter
  }

  const gain = ctx.createGain()
  envelope(gain.gain, opts.t0, opts.dur, opts.gain ?? 1, opts.duty ?? 1, opts.release ?? 0)
  node.connect(gain)
  gain.connect(opts.dest)
  src.start(opts.t0)
  src.stop(opts.t0 + opts.dur + 0.003)
}

function scheduleWet(
  ctx: BaseAudioContext,
  dest: AudioNode,
  slice: AudioBuffer,
  step: Step,
  t0: number,
  dur: number,
): void {
  const plain = { t0, dur, dest, gain: 1 }
  switch (step.op) {
    case 'skip':
      return
    case 'rev':
      playSlice(ctx, { ...plain, buffer: reverseBuffer(slice) })
      return
    case 'stut':
      playSlice(ctx, { ...plain, buffer: stutterBuffer(slice, step.repeats) })
      return
    case 'rep': {
      const reps = clamp(Math.round(step.repeats), 2, 8)
      const sub = dur / reps
      for (let k = 0; k < reps; k++) {
        playSlice(ctx, { buffer: slice, t0: t0 + k * sub, dur: sub, dest, rate: reps, gain: 1 })
      }
      return
    }
    case 'gate':
      playSlice(ctx, { ...plain, buffer: slice, duty: step.gate })
      return
    case 'pitch': {
      const rate = 2 ** (clamp(step.semitones, -24, 24) / 12)
      playSlice(ctx, { ...plain, buffer: slice, rate, loop: rate > 1.01 })
      return
    }
    case 'stop':
      playSlice(ctx, {
        ...plain,
        buffer: slice,
        rate: 1,
        rateEnd: 0.05,
        release: 0.62,
        filter: { type: 'lowpass', startHz: 4800, endHz: 160, q: 0.7 },
      })
      return
    case 'crush':
      playSlice(ctx, { ...plain, buffer: bitcrushBuffer(slice, step.bits, step.downsample) })
      return
    case 'dirt':
      playSlice(ctx, { ...plain, buffer: slice, shaper: distortCurve(step.drive), gain: 0.85 })
      return
    case 'sweep':
      playSlice(ctx, {
        ...plain,
        buffer: slice,
        filter: {
          type: step.sweepType,
          startHz: step.sweepStart,
          endHz: step.sweepEnd,
          q: step.sweepType === 'bandpass' ? 1.25 : 0.8,
        },
      })
      return
    case 'scatter':
      playSlice(ctx, { ...plain, buffer: scatterBuffer(slice, step) })
      return
    default:
      playSlice(ctx, { ...plain, buffer: slice })
  }
}

/** One glitch pass over the region. Live playback loops this buffer. */
export async function renderCycle(request: CycleRequest): Promise<AudioBuffer> {
  const regionDur = Math.max(0.05, request.regionEnd - request.regionStart)
  const sampleRate = request.source.sampleRate
  const frames = Math.max(1, Math.round(regionDur * sampleRate))
  const actualDur = frames / sampleRate
  const steps = request.steps.length > 0 ? request.steps : []
  if (steps.length === 0) {
    return extractSlice(request.source, request.regionStart, actualDur)
  }

  const offline = new OfflineAudioContext({
    numberOfChannels: request.source.numberOfChannels,
    length: frames,
    sampleRate,
  })
  const wet = clamp(request.wet, 0, 1)
  const dryBus = offline.createGain()
  const wetBus = offline.createGain()
  dryBus.gain.value = 1 - wet
  wetBus.gain.value = wet
  dryBus.connect(offline.destination)
  wetBus.connect(offline.destination)

  const renderDry = wet < 0.999
  const renderWet = wet > 0.001
  const sliceDur = actualDur / steps.length

  for (let i = 0; i < steps.length; i++) {
    const t0 = i * sliceDur
    const t1 = i === steps.length - 1 ? actualDur : (i + 1) * sliceDur
    const dur = Math.max(0.001, t1 - t0)
    const srcStart = request.regionStart + (t0 / actualDur) * regionDur
    const srcDur = (dur / actualDur) * regionDur
    const slice = extractSlice(request.source, srcStart, srcDur)
    if (renderDry) playSlice(offline, { buffer: slice, t0, dur, dest: dryBus, gain: 1 })
    if (renderWet) scheduleWet(offline, wetBus, slice, steps[i], t0, dur)
  }

  return offline.startRendering()
}

/** Repeat the heard loop offline and apply master volume. */
export async function repeatBuffer(cycle: AudioBuffer, repeats: number, volume: number): Promise<AudioBuffer> {
  const reps = Math.max(1, Math.floor(repeats))
  const length = Math.max(1, cycle.length * reps)
  const offline = new OfflineAudioContext({
    numberOfChannels: cycle.numberOfChannels,
    length,
    sampleRate: cycle.sampleRate,
  })
  const gain = offline.createGain()
  gain.gain.value = clamp(volume, 0, 1)
  gain.connect(offline.destination)
  for (let i = 0; i < reps; i++) {
    const src = offline.createBufferSource()
    src.buffer = cycle
    src.connect(gain)
    src.start(i * cycle.duration)
  }
  return offline.startRendering()
}
