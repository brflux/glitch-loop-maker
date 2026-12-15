export type Op =
  | 'thru'
  | 'rev'
  | 'stut'
  | 'rep'
  | 'skip'
  | 'gate'
  | 'pitch'
  | 'stop'
  | 'crush'
  | 'dirt'
  | 'sweep'
  | 'scatter'

export type SweepType = 'lowpass' | 'highpass' | 'bandpass'

export interface Step {
  op: Op
  salt: number
  repeats: number
  semitones: number
  gate: number
  bits: number
  downsample: number
  drive: number
  sweepStart: number
  sweepEnd: number
  sweepType: SweepType
  grainMs: number
}

export interface Snapshot {
  steps: Step[]
  seed: number
  drift: number
  pristine: boolean
  regionStart: number
  regionEnd: number
  bpm: number
  division: number
  sync: boolean
  wet: number
  selected: number
}
