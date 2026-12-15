import { hashSeed, mulberry32, type Rng } from './rng'
import type { Op, Step, SweepType } from './types'
import { clamp } from './util'

export interface OpInfo {
  id: Op
  label: string
  name: string
  blurb: string
  color: string
  weight: number
}

export const OPS: OpInfo[] = [
  { id: 'thru', label: 'THRU', name: 'Through', blurb: 'Play the slice straight.', color: '#e6d3b4', weight: 18 },
  { id: 'rev', label: 'REV', name: 'Reverse', blurb: 'Flip the slice backwards.', color: '#7fd7ff', weight: 12 },
  { id: 'stut', label: 'STUT', name: 'Stutter', blurb: 'Retrigger the front of the slice.', color: '#ffb020', weight: 14 },
  { id: 'rep', label: 'REP', name: 'Repeat', blurb: 'Play the whole slice faster, several times.', color: '#ff8a3d', weight: 8 },
  { id: 'skip', label: 'SKIP', name: 'Skip', blurb: 'Silence this step.', color: '#c48a80', weight: 6 },
  { id: 'gate', label: 'GATE', name: 'Gate', blurb: 'Chop the slice short.', color: '#e6d15a', weight: 8 },
  { id: 'pitch', label: 'PTCH', name: 'Pitch', blurb: 'Shift pitch and speed. Upward pitches fill the step.', color: '#e07cff', weight: 10 },
  { id: 'stop', label: 'STOP', name: 'Tape stop', blurb: 'Slow to a halt, like a deck stopping.', color: '#c49bff', weight: 6 },
  { id: 'crush', label: 'CRSH', name: 'Bitcrush', blurb: 'Reduce bit depth and sample rate.', color: '#9dff6a', weight: 8 },
  { id: 'dirt', label: 'DIRT', name: 'Distort', blurb: 'Wave-shape the slice.', color: '#ff6a4a', weight: 6 },
  { id: 'sweep', label: 'SWEP', name: 'Filter', blurb: 'Sweep a filter across the slice.', color: '#6aa7ff', weight: 8 },
  { id: 'scatter', label: 'SCAT', name: 'Scatter', blurb: 'Shuffle tiny grains inside the slice.', color: '#5dffc4', weight: 8 },
]

const OP_BY_ID = new Map(OPS.map((op) => [op.id, op]))

export function opInfo(op: Op): OpInfo {
  return OP_BY_ID.get(op) ?? OPS[0]
}

const REPEATS = [2, 3, 4, 4, 8]
const SEMIS = [-12, -12, -7, -5, -3, 3, 5, 7, 12, 12]
const SWEEPS: SweepType[] = ['lowpass', 'lowpass', 'highpass', 'bandpass']

function pickOp(rng: Rng): Op {
  const total = OPS.reduce((sum, op) => sum + op.weight, 0)
  let roll = rng() * total
  for (const op of OPS) {
    roll -= op.weight
    if (roll < 0) return op.id
  }
  return 'thru'
}

export function randomStep(rng: Rng): Step {
  return {
    op: pickOp(rng),
    salt: Math.floor(rng() * 0x7fffffff),
    repeats: REPEATS[Math.floor(rng() * REPEATS.length)],
    semitones: SEMIS[Math.floor(rng() * SEMIS.length)],
    gate: 0.22 + rng() * 0.56,
    bits: 4 + Math.floor(rng() * 6),
    downsample: 2 + Math.floor(rng() * 14),
    drive: 0.35 + rng() * 0.55,
    sweepStart: Math.round(140 + rng() * 1600),
    sweepEnd: Math.round(400 + rng() * 6400),
    sweepType: SWEEPS[Math.floor(rng() * SWEEPS.length)],
    grainMs: 24 + Math.floor(rng() * 70),
  }
}

/** Same seed, drift, and slice count always rebuild the same pattern. */
export function buildPattern(seed: number, drift: number, count: number): Step[] {
  const steps: Step[] = []
  const safeCount = Math.max(1, count)
  for (let i = 0; i < safeCount; i++) {
    steps.push(randomStep(mulberry32(hashSeed(seed, i, 1))))
  }
  for (let d = 1; d <= drift; d++) {
    const rng = mulberry32(hashSeed(seed, d, 2))
    const flips = Math.max(1, Math.round(safeCount * 0.34))
    for (let k = 0; k < flips; k++) {
      const idx = Math.floor(rng() * safeCount)
      steps[idx] = randomStep(rng)
    }
  }
  return steps
}

export function noteLength(bpm: number, division: number): number {
  return (60 / Math.max(40, bpm)) * (4 / division)
}

export function syncedSliceCount(regionDur: number, bpm: number, division: number): number {
  const slice = noteLength(bpm, division)
  return clamp(Math.round(regionDur / Math.max(0.02, slice)), 1, 32)
}
