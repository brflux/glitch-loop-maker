import '@fontsource/vt323/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import './style.css'
import { matchRate, trimBuffer } from './audio/buffers'
import { makeDemo } from './audio/demo'
import { encodeMp3, encodeWav } from './audio/encode'
import { Engine } from './audio/engine'
import { MicRecorder } from './audio/recorder'
import { renderCycle, repeatBuffer } from './audio/render'
import { buildPattern, noteLength, opInfo, OPS, randomStep, syncedSliceCount } from './pattern'
import { hashSeed, mulberry32, randomSeed } from './rng'
import type { Op, Snapshot, Step, SweepType } from './types'
import { WaveformView } from './ui/waveform'
import { clamp, fmtClock, fmtSeconds } from './util'

const MAX_EXPORT_SECONDS = 180
const MAX_FILE_BYTES = 64 * 1024 * 1024

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing #${id}`)
  return el as T
}

const app = must<HTMLElement>('app')
const sourceNameEl = must<HTMLElement>('source-name')
const fileInput = must<HTMLInputElement>('file-input')
const demoBtn = must<HTMLButtonElement>('btn-demo')
const recBtn = must<HTMLButtonElement>('btn-rec')
const meter = must<HTMLElement>('meter')
const meterBar = must<HTMLElement>('meter-bar')
const recTime = must<HTMLElement>('rec-time')
const monitorInput = must<HTMLInputElement>('monitor')
const playBtn = must<HTMLButtonElement>('btn-play')
const timeReadout = must<HTMLElement>('time-readout')
const volumeInput = must<HTMLInputElement>('volume')
const wetInput = must<HTMLInputElement>('wet')
const bpmInput = must<HTMLInputElement>('bpm')
const divisionInput = must<HTMLSelectElement>('division')
const syncInput = must<HTMLInputElement>('sync')
const slicesInput = must<HTMLInputElement>('slices')
const seedInput = must<HTMLInputElement>('seed-input')
const seedApply = must<HTMLButtonElement>('btn-seed-apply')
const randomBtn = must<HTMLButtonElement>('btn-random')
const mutateBtn = must<HTMLButtonElement>('btn-mutate')
const undoBtn = must<HTMLButtonElement>('btn-undo')
const driftEl = must<HTMLElement>('drift-readout')
const stepsEl = must<HTMLElement>('steps')
const inspector = must<HTMLElement>('inspector')
const regionReadout = must<HTMLElement>('region-readout')
const sliceReadout = must<HTMLElement>('slice-readout')
const repeatsInput = must<HTMLInputElement>('repeats')
const lengthInput = must<HTMLInputElement>('length')
const exportNote = must<HTMLElement>('export-note')
const wavBtn = must<HTMLButtonElement>('btn-wav')
const mp3Btn = must<HTMLButtonElement>('btn-mp3')
const statusEl = must<HTMLElement>('status')
const dropVeil = must<HTMLElement>('drop-veil')

const engine = new Engine()
const monitor = engine.ctx.createGain()
monitor.gain.value = 0
monitor.connect(engine.ctx.destination)
const recorder = new MicRecorder(engine.ctx, monitor)

interface State {
  source: AudioBuffer | null
  sourceName: string
  regionStart: number
  regionEnd: number
  bpm: number
  division: number
  sync: boolean
  steps: Step[]
  seed: number
  drift: number
  pristine: boolean
  wet: number
  volume: number
  repeats: number
  selected: number
}

const hashed = readHash()
const state: State = {
  source: null,
  sourceName: 'No sound yet',
  regionStart: 0,
  regionEnd: 0,
  bpm: 90,
  division: 8,
  sync: true,
  steps: [],
  seed: hashed?.seed ?? 186040,
  drift: hashed?.drift ?? 0,
  pristine: true,
  wet: 1,
  volume: 0.85,
  repeats: 4,
  selected: 0,
}

const undoStack: Snapshot[] = []
let lastLevel = 0
let renderToken = 0
let renderCount = 0
let busy = 0
let renderTimer = 0
let statusTimer = 0
let exporting = false
let paramUndoArmed = false
let timingUndoArmed = false
let wetUndoArmed = false
let dragDepth = 0

const waveform = new WaveformView(must('wave-static'), must('wave-play'), {
  onGestureStart: () => pushUndo(),
  onRegion: (start, end, commit) => onRegion(start, end, commit),
})

function readHash(): { seed: number; drift: number } | null {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  if (!params.has('s')) return null
  const seed = Number(params.get('s'))
  const drift = Number(params.get('d') ?? '0')
  if (!Number.isFinite(seed)) return null
  return { seed: Math.max(0, Math.floor(seed)), drift: Math.max(0, Math.floor(Number.isFinite(drift) ? drift : 0)) }
}

function writeHash(): void {
  const next = state.pristine ? `#s=${state.seed}&d=${state.drift}` : ''
  const url = `${location.pathname}${location.search}${next}`
  if (`${location.pathname}${location.search}${location.hash}` !== url) history.replaceState(null, '', url)
}

function snapshot(): Snapshot {
  return {
    steps: state.steps.map((step) => ({ ...step })),
    seed: state.seed,
    drift: state.drift,
    pristine: state.pristine,
    regionStart: state.regionStart,
    regionEnd: state.regionEnd,
    bpm: state.bpm,
    division: state.division,
    sync: state.sync,
    wet: state.wet,
    selected: state.selected,
  }
}

function pushUndo(): void {
  undoStack.push(snapshot())
  if (undoStack.length > 40) undoStack.shift()
  syncUndo()
}

function syncUndo(): void {
  undoBtn.disabled = undoStack.length === 0
}

function beginBusy(): void {
  busy += 1
  app.dataset.busy = 'true'
}

function endBusy(): void {
  busy = Math.max(0, busy - 1)
  if (busy === 0) app.dataset.busy = 'false'
}

function setStatus(text: string, hold = false): void {
  statusEl.textContent = text
  window.clearTimeout(statusTimer)
  if (!hold && text) {
    statusTimer = window.setTimeout(() => {
      if (statusEl.textContent === text) statusEl.textContent = ''
    }, 4800)
  }
}

function regionDuration(): number {
  return Math.max(0, state.regionEnd - state.regionStart)
}

function paintMeta(): void {
  app.dataset.playing = engine.playing ? 'true' : 'false'
  app.dataset.duration = state.source ? state.source.duration.toFixed(3) : '0'
  app.dataset.level = lastLevel.toFixed(4)
  app.dataset.playhead = engine.position().toFixed(3)
  app.dataset.seed = String(state.seed)
  app.dataset.drift = String(state.drift)
  app.dataset.pristine = state.pristine ? 'true' : 'false'
  app.dataset.slices = String(state.steps.length)
  app.dataset.regionStart = state.regionStart.toFixed(4)
  app.dataset.regionEnd = state.regionEnd.toFixed(4)
}

function syncPlayButton(): void {
  playBtn.textContent = engine.playing ? 'Stop' : 'Play'
  playBtn.setAttribute('aria-pressed', engine.playing ? 'true' : 'false')
}

function syncSeedUi(): void {
  if (document.activeElement !== seedInput) seedInput.value = String(state.seed)
  driftEl.textContent = state.pristine ? (state.drift > 0 ? `drift ${state.drift}` : 'matches seed') : 'edited'
  writeHash()
}

function updateReadouts(): void {
  regionReadout.textContent = `${fmtSeconds(state.regionStart)}s – ${fmtSeconds(state.regionEnd)}s`
  const count = state.steps.length
  const ms = count > 0 ? (regionDuration() / count) * 1000 : 0
  const grid = state.sync ? ` · 1/${state.division} @ ${state.bpm}` : ' · free'
  sliceReadout.textContent = `${count} slice${count === 1 ? '' : 's'} · ${ms.toFixed(0)} ms${grid}`
  if (!engine.playing) timeReadout.textContent = `0:00.0 / ${fmtClock(regionDuration())}`
  sourceNameEl.textContent = state.sourceName
  sourceNameEl.title = state.sourceName
  paintMeta()
}

function refreshWaveSteps(): void {
  waveform.setSteps(
    state.steps.map((step) => step.op),
    state.steps.map((step) => opInfo(step.op).color),
  )
}

function renderSteps(flash = false): void {
  stepsEl.innerHTML = state.steps
    .map((step, index) => {
      const info = opInfo(step.op)
      const selected = index === state.selected
      return `<button type="button" class="step${flash ? ' flash' : ''}" data-index="${index}" data-op="${step.op}" aria-pressed="${selected}" style="--step:${info.color}">
        <span class="step-i">${String(index + 1).padStart(2, '0')}</span>
        <span class="step-op">${info.label}</span>
      </button>`
    })
    .join('')
}

function formatParam(key: string, value: number): string {
  if (key === 'gate' || key === 'drive') return `${Math.round(value * 100)}%`
  if (key === 'semitones') return `${value > 0 ? '+' : ''}${Math.round(value)}`
  if (key === 'sweepStart' || key === 'sweepEnd') return `${Math.round(value)} Hz`
  if (key === 'grainMs') return `${Math.round(value)} ms`
  return String(Math.round(value))
}

function paramFields(step: Step): { key: string; label: string; min: number; max: number; step: number }[] {
  switch (step.op) {
    case 'stut':
    case 'rep':
      return [{ key: 'repeats', label: 'Repeats', min: 2, max: 8, step: 1 }]
    case 'pitch':
      return [{ key: 'semitones', label: 'Semitones', min: -24, max: 24, step: 1 }]
    case 'gate':
      return [{ key: 'gate', label: 'Duty', min: 0.08, max: 0.92, step: 0.01 }]
    case 'crush':
      return [
        { key: 'bits', label: 'Bits', min: 4, max: 12, step: 1 },
        { key: 'downsample', label: 'Hold', min: 1, max: 24, step: 1 },
      ]
    case 'dirt':
      return [{ key: 'drive', label: 'Drive', min: 0.05, max: 1, step: 0.01 }]
    case 'sweep':
      return [
        { key: 'sweepStart', label: 'From', min: 80, max: 8000, step: 1 },
        { key: 'sweepEnd', label: 'To', min: 80, max: 12000, step: 1 },
      ]
    case 'scatter':
      return [{ key: 'grainMs', label: 'Grain', min: 15, max: 120, step: 1 }]
    default:
      return []
  }
}

function stepValue(step: Step, key: string): number {
  switch (key) {
    case 'repeats':
      return step.repeats
    case 'semitones':
      return step.semitones
    case 'gate':
      return step.gate
    case 'bits':
      return step.bits
    case 'downsample':
      return step.downsample
    case 'drive':
      return step.drive
    case 'sweepStart':
      return step.sweepStart
    case 'sweepEnd':
      return step.sweepEnd
    case 'grainMs':
      return step.grainMs
    default:
      return 0
  }
}

function setStepValue(step: Step, key: string, value: number): void {
  switch (key) {
    case 'repeats':
      step.repeats = value
      break
    case 'semitones':
      step.semitones = value
      break
    case 'gate':
      step.gate = value
      break
    case 'bits':
      step.bits = value
      break
    case 'downsample':
      step.downsample = value
      break
    case 'drive':
      step.drive = value
      break
    case 'sweepStart':
      step.sweepStart = value
      break
    case 'sweepEnd':
      step.sweepEnd = value
      break
    case 'grainMs':
      step.grainMs = value
      break
    default:
      break
  }
}

function renderInspector(): void {
  const step = state.steps[state.selected]
  if (!step) {
    inspector.innerHTML = '<p class="hint">Load a sound to start cutting.</p>'
    return
  }
  const info = opInfo(step.op)
  const ops = OPS.map(
    (op) =>
      `<button type="button" class="op" id="op-${op.id}" data-set-op="${op.id}" aria-pressed="${op.id === step.op}" style="--step:${op.color}">${op.label}</button>`,
  ).join('')
  const fields = paramFields(step)
    .map((field) => {
      const value = stepValue(step, field.key)
      return `<label class="slider">${field.label}
        <input data-param="${field.key}" type="range" min="${field.min}" max="${field.max}" step="${field.step}" value="${value}" />
        <output>${formatParam(field.key, value)}</output>
      </label>`
    })
    .join('')
  const sweep =
    step.op === 'sweep'
      ? `<div class="sweep-types">${(['lowpass', 'highpass', 'bandpass'] as SweepType[])
          .map(
            (type) =>
              `<button type="button" data-sweep="${type}" aria-pressed="${step.sweepType === type}">${type === 'lowpass' ? 'LP' : type === 'highpass' ? 'HP' : 'BP'}</button>`,
          )
          .join('')}</div>`
      : ''
  inspector.innerHTML = `
    <div class="inspector-head"><span>Step ${String(state.selected + 1).padStart(2, '0')}</span><strong>${info.name}</strong></div>
    <p class="hint">${info.blurb}</p>
    <div class="ops">${ops}</div>
    <div class="params">${fields}${sweep}</div>
  `
}

function selectedStep(): Step | undefined {
  return state.steps[state.selected]
}

function markEdited(): void {
  state.pristine = false
  syncSeedUi()
}

function afterPatternChange(flash: boolean): void {
  state.selected = clamp(state.selected, 0, Math.max(0, state.steps.length - 1))
  renderSteps(flash)
  renderInspector()
  refreshWaveSteps()
  syncSeedUi()
  updateReadouts()
  scheduleRender()
}

function defaultRegion(duration: number): { start: number; end: number } {
  const bar = (60 / state.bpm) * 4
  const want = Math.min(duration, bar * 2)
  if (!state.sync) return { start: 0, end: Math.max(Math.min(0.05, duration), want) }
  const note = noteLength(state.bpm, state.division)
  if (want < note * 0.75) return { start: 0, end: duration }
  let count = clamp(Math.round(want / note), 1, 32)
  let end = count * note
  if (end > duration + 0.0001) {
    count = Math.max(1, Math.floor(duration / note))
    end = count > 0 ? count * note : duration
  }
  if (end < 0.05) end = duration
  return { start: 0, end: Math.min(duration, end) }
}

function snapRegion(): void {
  if (!state.source || !state.sync) return
  const duration = state.source.duration
  const note = noteLength(state.bpm, state.division)
  const start = clamp(state.regionStart, 0, duration)
  if (duration - start < note * 0.75) {
    state.regionStart = start
    state.regionEnd = duration
    return
  }
  let count = clamp(Math.round((state.regionEnd - start) / note), 1, 32)
  let end = start + count * note
  if (end > duration + 0.0001) {
    count = Math.max(1, Math.floor((duration - start) / note))
    end = start + count * note
  }
  if (end - start < 0.05) end = Math.min(duration, start + Math.max(note, 0.05))
  state.regionStart = start
  state.regionEnd = Math.min(duration, Math.max(start + 0.05, end))
}

function applySliceCount(): void {
  const count =
    state.sync && state.source
      ? syncedSliceCount(regionDuration(), state.bpm, state.division)
      : clamp(Math.round(Number(slicesInput.value) || state.steps.length || 1), 1, 32)
  slicesInput.value = String(count)
  slicesInput.disabled = state.sync
  if (count === state.steps.length && state.steps.length > 0) return
  if (state.pristine || state.steps.length === 0) {
    state.steps = buildPattern(state.seed, state.drift, count)
  } else {
    const next: Step[] = []
    for (let i = 0; i < count; i++) {
      const existing = state.steps[i]
      next.push(existing ? { ...existing } : randomStep(mulberry32(hashSeed(state.seed, i, 9))))
    }
    state.steps = next
  }
  state.selected = clamp(state.selected, 0, count - 1)
}

function maxRepeats(cycle: number): number {
  if (cycle <= 0.05) return 1
  return clamp(Math.floor(MAX_EXPORT_SECONDS / cycle), 1, 64)
}

function syncLengthField(): void {
  const cycle = engine.cycle?.duration ?? regionDuration()
  const limit = maxRepeats(cycle)
  if (state.repeats > limit) state.repeats = limit
  repeatsInput.max = String(limit)
  repeatsInput.value = String(state.repeats)
  if (document.activeElement !== lengthInput) lengthInput.value = (state.repeats * cycle).toFixed(2)
  const total = state.repeats * cycle
  exportNote.textContent = total >= MAX_EXPORT_SECONDS - 0.05 ? 'capped at 3 min' : ''
}

function scheduleRender(): void {
  window.clearTimeout(renderTimer)
  renderTimer = window.setTimeout(() => {
    void produceCycle().catch((error: unknown) => {
      setStatus(error instanceof Error ? error.message : 'Could not render the loop.', true)
    })
  }, 40)
}

async function produceCycle(): Promise<AudioBuffer> {
  if (!state.source) throw new Error('Load a sound first.')
  const id = ++renderToken
  const request = {
    source: state.source,
    regionStart: state.regionStart,
    regionEnd: state.regionEnd,
    steps: state.steps.map((step) => ({ ...step })),
    wet: state.wet,
  }
  beginBusy()
  try {
    const cycle = await renderCycle(request)
    if (id === renderToken) {
      engine.setCycle(cycle)
      renderCount += 1
      app.dataset.render = String(renderCount)
      app.dataset.ready = 'true'
      syncLengthField()
      paintMeta()
    }
    return cycle
  } finally {
    endBusy()
  }
}

function setSource(buffer: AudioBuffer, name: string): void {
  engine.stop()
  syncPlayButton()
  undoStack.length = 0
  syncUndo()
  state.source = buffer
  state.sourceName = name
  const region = defaultRegion(buffer.duration)
  state.regionStart = region.start
  state.regionEnd = region.end
  applySliceCount()
  waveform.setBuffer(buffer)
  waveform.setRegion(state.regionStart, state.regionEnd)
  refreshWaveSteps()
  renderSteps()
  renderInspector()
  syncSeedUi()
  updateReadouts()
  void produceCycle().catch((error: unknown) => {
    setStatus(error instanceof Error ? error.message : 'Could not render the loop.', true)
  })
}

function loadDemo(): void {
  state.bpm = 90
  state.division = 8
  state.sync = true
  bpmInput.value = '90'
  divisionInput.value = '8'
  syncInput.checked = true
  const buffer = makeDemo(engine.ctx.sampleRate, 90)
  setSource(buffer, 'Demo beat')
  setStatus('Demo beat — 90 BPM, two bars.')
}

function looksLikeAudio(file: File): boolean {
  if (file.type.startsWith('audio/')) return true
  return /\.(wav|mp3|ogg|oga|m4a|aac|flac|aif|aiff|webm|caf)$/i.test(file.name)
}

async function loadFile(file: File): Promise<void> {
  if (!looksLikeAudio(file)) {
    setStatus('Drop an audio file — WAV, MP3, OGG, FLAC, or M4A.', true)
    return
  }
  if (file.size > MAX_FILE_BYTES) {
    setStatus('That file is over 64 MB. Trim it and try again.', true)
    return
  }
  setStatus('Decoding…', true)
  try {
    await engine.resume()
    const raw = await file.arrayBuffer()
    const decoded = await engine.ctx.decodeAudioData(raw.slice(0))
    const matched = await matchRate(decoded, engine.ctx.sampleRate)
    const trimmed = trimBuffer(matched, MAX_EXPORT_SECONDS)
    setSource(trimmed, file.name)
    setStatus(trimmed !== matched ? `Using the first 3 minutes of ${file.name}.` : `Loaded ${file.name}.`)
  } catch {
    setStatus('Could not decode that file. Try WAV, MP3, OGG, FLAC, or M4A.', true)
  }
}

function onRegion(start: number, end: number, commit: boolean): void {
  state.regionStart = start
  state.regionEnd = end
  if (!commit) {
    updateReadouts()
    return
  }
  const top = undoStack[undoStack.length - 1]
  const same =
    !!top &&
    Math.abs(top.regionStart - start) < 0.0005 &&
    Math.abs(top.regionEnd - end) < 0.0005
  if (same) {
    undoStack.pop()
    syncUndo()
    updateReadouts()
    return
  }
  if (state.sync) snapRegion()
  waveform.setRegion(state.regionStart, state.regionEnd)
  applySliceCount()
  refreshWaveSteps()
  renderSteps()
  renderInspector()
  updateReadouts()
  scheduleRender()
}

function restore(snap: Snapshot): void {
  state.steps = snap.steps.map((step) => ({ ...step }))
  state.seed = snap.seed
  state.drift = snap.drift
  state.pristine = snap.pristine
  state.bpm = snap.bpm
  state.division = snap.division
  state.sync = snap.sync
  state.wet = snap.wet
  state.selected = snap.selected
  const duration = state.source?.duration ?? snap.regionEnd
  state.regionStart = clamp(snap.regionStart, 0, duration)
  state.regionEnd = clamp(snap.regionEnd, 0, duration)
  if (state.regionEnd - state.regionStart < 0.05) {
    state.regionStart = 0
    state.regionEnd = duration
  }
  bpmInput.value = String(state.bpm)
  divisionInput.value = String(state.division)
  syncInput.checked = state.sync
  wetInput.value = String(state.wet)
  slicesInput.disabled = state.sync
  slicesInput.value = String(state.steps.length)
  waveform.setRegion(state.regionStart, state.regionEnd)
  engine.setVolume(state.volume)
  afterPatternChange(false)
  syncUndo()
}

function undo(): void {
  const snap = undoStack.pop()
  if (!snap) return
  restore(snap)
}

function randomize(): void {
  pushUndo()
  state.seed = randomSeed()
  state.drift = 0
  state.pristine = true
  seedInput.value = String(state.seed)
  state.steps = buildPattern(state.seed, 0, Math.max(1, state.steps.length))
  afterPatternChange(true)
}

function mutate(): void {
  if (state.steps.length === 0) return
  pushUndo()
  if (state.pristine) {
    state.drift += 1
    state.steps = buildPattern(state.seed, state.drift, state.steps.length)
  } else {
    const rng = mulberry32(randomSeed() || 1)
    const flips = Math.max(1, Math.round(state.steps.length * 0.34))
    for (let i = 0; i < flips; i++) state.steps[Math.floor(rng() * state.steps.length)] = randomStep(rng)
  }
  afterPatternChange(true)
}

let applyFlash = 0

function applySeed(): void {
  const seed = Math.max(0, Math.floor(Number(seedInput.value)))
  if (!Number.isFinite(seed)) return
  pushUndo()
  state.seed = seed
  state.drift = 0
  state.pristine = true
  state.steps = buildPattern(seed, 0, Math.max(1, state.steps.length || 8))
  afterPatternChange(true)
  seedApply.textContent = 'Applied'
  seedApply.classList.add('applied')
  seedApply.setAttribute('aria-pressed', 'true')
  window.clearTimeout(applyFlash)
  applyFlash = window.setTimeout(() => {
    seedApply.textContent = 'Apply'
    seedApply.classList.remove('applied')
    seedApply.removeAttribute('aria-pressed')
  }, 900)
}

async function togglePlay(): Promise<void> {
  if (!state.source) {
    setStatus('Load a sound first.', true)
    return
  }
  if (recorder.recording) return
  engine.unlock()
  try {
    if (engine.playing) engine.stop()
    else {
      if (!engine.cycle) await produceCycle()
      await engine.play()
    }
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Playback failed.', true)
  }
  syncPlayButton()
  paintMeta()
}

function recordingName(): string {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `Recording ${hh}${mm}${ss}`
}

function resetRecUi(): void {
  recBtn.textContent = 'Rec'
  recBtn.classList.remove('hot')
  recBtn.setAttribute('aria-pressed', 'false')
  meter.hidden = true
  recTime.hidden = true
  lastLevel = 0
  app.dataset.level = '0'
  meterBar.style.width = '0%'
}

async function toggleRec(): Promise<void> {
  if (recorder.recording) {
    const buffer = await recorder.stop()
    resetRecUi()
    if (!buffer) {
      setStatus('Recording was empty.', true)
      return
    }
    setSource(buffer, recordingName())
    setStatus('Recording loaded.')
    return
  }
  try {
    engine.stop()
    syncPlayButton()
    engine.unlock()
    recorder.setMonitor(monitorInput.checked)
    await recorder.start()
    recBtn.textContent = 'Stop'
    recBtn.classList.add('hot')
    recBtn.setAttribute('aria-pressed', 'true')
    meter.hidden = false
    recTime.hidden = false
    recTime.textContent = '0:00'
    setStatus('Recording… headphones on if you use the monitor.')
  } catch (error) {
    resetRecUi()
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      setStatus('Microphone permission was blocked.', true)
    } else if (error instanceof Error) {
      setStatus(error.message, true)
    } else {
      setStatus('Could not open the microphone.', true)
    }
  }
}

function isAppleTouch(): boolean {
  const ua = navigator.userAgent
  if (/iPad|iPhone|iPod/.test(ua)) return true
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
}

async function downloadBlob(blob: Blob, filename: string): Promise<'saved' | 'shared' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' })
  const share = navigator.share?.bind(navigator)
  const canShareFiles = !share || !navigator.canShare ? true : navigator.canShare({ files: [file] })
  if (isAppleTouch() && share && canShareFiles) {
    try {
      await share({ files: [file], title: filename })
      return 'shared'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    }
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 15000)
  return 'saved'
}

function exportName(ext: string): string {
  const base = state.sourceName
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'loop'
  return `${base}-x${state.repeats}.${ext}`
}

async function exportAs(kind: 'wav' | 'mp3'): Promise<void> {
  if (exporting) return
  if (!state.source) {
    setStatus('Load a sound first.', true)
    return
  }
  exporting = true
  beginBusy()
  try {
    setStatus(kind === 'wav' ? 'Rendering WAV…' : 'Rendering MP3…', true)
    const cycle = await produceCycle()
    const rendered = await repeatBuffer(cycle, state.repeats, state.volume)
    const blob =
      kind === 'wav'
        ? encodeWav(rendered)
        : await encodeMp3(rendered, (ratio) => setStatus(`Encoding MP3 ${Math.round(ratio * 100)}%`, true))
    const name = exportName(kind)
    const how = await downloadBlob(blob, name)
    if (how === 'cancelled') setStatus('Export cancelled.')
    else if (how === 'shared') setStatus('Save it to Files from the share sheet.')
    else setStatus(`Saved ${name}`)
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Export failed.', true)
  } finally {
    exporting = false
    endBusy()
  }
}

function onTimingChange(commit: boolean): void {
  const typed = Number(bpmInput.value)
  if (Number.isFinite(typed) && typed >= 40 && typed <= 240) state.bpm = Math.round(typed)
  else if (commit) state.bpm = clamp(Math.round(Number.isFinite(typed) ? typed : state.bpm), 40, 240)
  else return
  if (commit) bpmInput.value = String(state.bpm)
  state.division = Number(divisionInput.value) || 8
  if (state.sync) snapRegion()
  applySliceCount()
  waveform.setRegion(state.regionStart, state.regionEnd)
  refreshWaveSteps()
  renderSteps()
  renderInspector()
  updateReadouts()
  scheduleRender()
}

function bind(): void {
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file) void loadFile(file)
  })
  demoBtn.addEventListener('click', () => loadDemo())
  playBtn.addEventListener('click', () => void togglePlay())
  recBtn.addEventListener('click', () => void toggleRec())
  randomBtn.addEventListener('click', () => randomize())
  mutateBtn.addEventListener('click', () => mutate())
  undoBtn.addEventListener('click', () => undo())
  seedApply.addEventListener('click', () => applySeed())
  seedInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      applySeed()
    }
  })
  wavBtn.addEventListener('click', () => void exportAs('wav'))
  mp3Btn.addEventListener('click', () => void exportAs('mp3'))

  volumeInput.addEventListener('input', () => {
    state.volume = clamp(Number(volumeInput.value) || 0, 0, 1)
    engine.setVolume(state.volume)
  })

  const arm =
    (flag: 'wet' | 'timing') =>
    () => {
      if (flag === 'wet') {
        if (!wetUndoArmed) pushUndo()
        wetUndoArmed = true
      } else if (!timingUndoArmed) {
        pushUndo()
        timingUndoArmed = true
      }
    }
  wetInput.addEventListener('pointerdown', arm('wet'))
  wetInput.addEventListener('input', () => {
    if (!wetUndoArmed) pushUndo()
    wetUndoArmed = true
    state.wet = clamp(Number(wetInput.value) || 0, 0, 1)
    scheduleRender()
  })
  wetInput.addEventListener('change', () => {
    wetUndoArmed = false
  })

  bpmInput.addEventListener('pointerdown', arm('timing'))
  bpmInput.addEventListener('input', () => {
    if (!timingUndoArmed) pushUndo()
    timingUndoArmed = true
    onTimingChange(false)
  })
  bpmInput.addEventListener('change', () => {
    timingUndoArmed = false
    onTimingChange(true)
  })
  divisionInput.addEventListener('change', () => {
    pushUndo()
    onTimingChange(true)
  })
  syncInput.addEventListener('change', () => {
    pushUndo()
    state.sync = syncInput.checked
    slicesInput.disabled = state.sync
    if (state.sync) snapRegion()
    applySliceCount()
    waveform.setRegion(state.regionStart, state.regionEnd)
    refreshWaveSteps()
    renderSteps()
    renderInspector()
    updateReadouts()
    scheduleRender()
  })

  slicesInput.addEventListener('pointerdown', () => {
    if (state.sync) return
    if (!paramUndoArmed) pushUndo()
    paramUndoArmed = true
  })
  slicesInput.addEventListener('input', () => {
    if (state.sync) return
    if (!paramUndoArmed) pushUndo()
    paramUndoArmed = true
    applySliceCount()
    refreshWaveSteps()
    renderSteps()
    renderInspector()
    updateReadouts()
    scheduleRender()
  })
  slicesInput.addEventListener('change', () => {
    paramUndoArmed = false
  })

  repeatsInput.addEventListener('change', () => {
    const cycle = engine.cycle?.duration ?? regionDuration()
    state.repeats = clamp(Math.round(Number(repeatsInput.value) || 1), 1, maxRepeats(cycle))
    syncLengthField()
  })
  lengthInput.addEventListener('change', () => {
    const cycle = Math.max(0.05, engine.cycle?.duration ?? regionDuration())
    const want = Number(lengthInput.value)
    state.repeats = clamp(Math.round((Number.isFinite(want) ? want : cycle) / cycle), 1, maxRepeats(cycle))
    syncLengthField()
  })

  monitorInput.addEventListener('change', () => recorder.setMonitor(monitorInput.checked))

  stepsEl.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('.step')
    if (!button) return
    const index = Number(button.dataset.index)
    if (!Number.isFinite(index) || index === state.selected) return
    state.selected = index
    renderSteps()
    renderInspector()
  })

  inspector.addEventListener('click', (event) => {
    const target = event.target as HTMLElement
    const opButton = target.closest<HTMLElement>('[data-set-op]')
    if (opButton?.dataset.setOp) {
      const step = selectedStep()
      if (!step) return
      const next = opButton.dataset.setOp as Op
      if (step.op === next) return
      pushUndo()
      step.op = next
      markEdited()
      renderSteps()
      renderInspector()
      refreshWaveSteps()
      scheduleRender()
      return
    }
    const sweepButton = target.closest<HTMLElement>('[data-sweep]')
    if (sweepButton?.dataset.sweep) {
      const step = selectedStep()
      if (!step) return
      const next = sweepButton.dataset.sweep as SweepType
      if (step.sweepType === next) return
      pushUndo()
      step.sweepType = next
      markEdited()
      renderInspector()
      scheduleRender()
    }
  })

  inspector.addEventListener('pointerdown', (event) => {
    if ((event.target as HTMLElement).closest('input[data-param]')) {
      if (!paramUndoArmed) pushUndo()
      paramUndoArmed = true
    }
  })
  inspector.addEventListener('input', (event) => {
    const input = event.target as HTMLInputElement
    if (!input.dataset.param) return
    const step = selectedStep()
    if (!step) return
    if (!paramUndoArmed) pushUndo()
    paramUndoArmed = true
    setStepValue(step, input.dataset.param, Number(input.value))
    const output = input.parentElement?.querySelector('output')
    if (output) output.textContent = formatParam(input.dataset.param, Number(input.value))
    markEdited()
    scheduleRender()
  })
  inspector.addEventListener('change', () => {
    paramUndoArmed = false
  })

  window.addEventListener('pointerdown', () => engine.unlock(), { once: false })
  window.addEventListener('keydown', (event) => {
    const tag = (event.target as HTMLElement).tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (event.code === 'Space') {
      event.preventDefault()
      void togglePlay()
    } else if ((event.key === 'r' || event.key === 'R') && !event.metaKey && !event.ctrlKey) {
      randomize()
    } else if ((event.key === 'm' || event.key === 'M') && !event.metaKey && !event.ctrlKey) {
      mutate()
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault()
      undo()
    }
  })

  const draggingFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  window.addEventListener('dragenter', (event) => {
    if (!draggingFiles(event)) return
    dragDepth += 1
    dropVeil.hidden = false
  })
  window.addEventListener('dragover', (event) => {
    if (!draggingFiles(event)) return
    event.preventDefault()
  })
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dropVeil.hidden = true
  })
  window.addEventListener('drop', (event) => {
    if (!event.dataTransfer) return
    event.preventDefault()
    dragDepth = 0
    dropVeil.hidden = true
    const file = Array.from(event.dataTransfer.files).find(looksLikeAudio)
    if (file) void loadFile(file)
    else setStatus('Drop an audio file — WAV, MP3, OGG, FLAC, or M4A.', true)
  })

  for (const input of document.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
    input.addEventListener('wheel', (event) => event.preventDefault(), { passive: false })
  }
}

function frame(): void {
  if (engine.playing) {
    const pos = engine.position()
    const duration = state.source?.duration ?? 1
    const cycle = engine.cycle?.duration || regionDuration() || 1
    const absolute = state.regionStart + (pos / cycle) * regionDuration()
    waveform.setPlayhead(absolute, true)
    timeReadout.textContent = `${fmtClock(pos)} / ${fmtClock(regionDuration())}`
    app.dataset.playhead = pos.toFixed(3)
    if (absolute > duration + 1) waveform.setPlayhead(state.regionStart, true)
  } else {
    waveform.setPlayhead(state.regionStart, false)
  }
  if ((playBtn.textContent === 'Stop') !== engine.playing) syncPlayButton()
  app.dataset.playing = engine.playing ? 'true' : 'false'
  requestAnimationFrame(frame)
}

recorder.onLevel = (rms) => {
  lastLevel = rms
  app.dataset.level = rms.toFixed(4)
  meterBar.style.width = `${Math.min(100, Math.sqrt(rms) * 220)}%`
}
recorder.onAutoStop = (buffer) => {
  resetRecUi()
  setSource(buffer, recordingName())
  setStatus('Hit the 90 second cap. Recording loaded.')
}

function formatRec(seconds: number): string {
  const total = Math.floor(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

recorder.onTick = (seconds) => {
  recTime.textContent = formatRec(seconds)
}

window.__glitch = {
  cycle: () => engine.cycle,
  steps: () => state.steps.map((step) => step.op),
  params: () => state.steps.map((step) => ({ ...step })),
}

declare global {
  interface Window {
    __glitch: {
      cycle: () => AudioBuffer | null
      steps: () => string[]
      params: () => Step[]
    }
  }
}

bind()
bpmInput.value = String(state.bpm)
divisionInput.value = String(state.division)
seedInput.value = String(state.seed)
syncInput.checked = state.sync
slicesInput.disabled = true
volumeInput.value = String(state.volume)
wetInput.value = String(state.wet)
engine.setVolume(state.volume)
syncUndo()
loadDemo()
requestAnimationFrame(frame)
