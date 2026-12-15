# Glitch Loop Maker

Live site: https://brflux.github.io/glitch-loop-maker/

A browser instrument for cutting a loop and scrambling it. Built for lo-fi beats, noise, and field recordings. Import a sound or record the mic, pick a region, slice it to a tempo grid, then stutter, reverse, crush, and scatter the steps.

Everything runs in the browser. Imported audio and microphone recordings never leave the machine.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5173/glitch-loop-maker/

## Use

- **Import** or drop a WAV, MP3, OGG, FLAC, or M4A/AAC file. The browser has to be able to decode it (AAC/M4A depends on the browser). On an iPhone, Import opens the Files picker, and Export opens the share sheet so you can save to Files. Tapping a field does not zoom the page.
- **Rec** records the microphone. A level meter shows while you record. **Mon** is a headphone monitor, off by default so speakers do not feed back. The take becomes the loop, same as an imported file.
- Drag on the waveform to choose the loop. Drag the edges to trim, or drag inside the region to move it. Playback loops that region.
- **BPM** and the note division set the slice grid when **Sync** is on. Turn Sync off to pick any slice count from 1 to 32.
- **Randomize** builds a new pattern from a fresh seed. **Mutate** nudges it. Type a seed and **Apply** to get that pattern back for the current slice count. The address bar keeps `#s=<seed>&d=<drift>` while the pattern still matches the seed. Manual slice edits show **edited** and are not stored in the seed. **Undo** steps backward.
- Click a slice, then pick an operation: through, reverse, stutter, repeat, skip, gate, pitch, tape stop, bitcrush, distort, filter sweep, or granular scatter.
- **Vol** is the master level. **Dry/Wet** blends the original region with the glitch.
- **Loops** and **Length** set how many times the loop is rendered (length snaps to whole loops, 3 minutes max). **Export WAV** or **Export MP3**. The loop is rendered with the Web Audio offline context, then repeated, so the file matches playback. MP3 is 192 kbps via [lamejs](https://github.com/breezystack/lamejs) (LGPL-3.0).

Space plays and stops. R randomizes, M mutates, Ctrl/Cmd+Z undoes.

## Build and deploy

The public site is https://brflux.github.io/glitch-loop-maker/. Source is https://github.com/brflux/glitch-loop-maker. Every push to `main` builds with Vite (`base` is `/glitch-loop-maker/`) and deploys to GitHub Pages.

```bash
npm run build
```

Microphone capture needs HTTPS or localhost. The Pages site is HTTPS, so the mic works there.

## Tests

```bash
npm test
```

The smoke test launches the installed Google Chrome. It imports WAV, MP3, OGG, FLAC, and M4A, records from a fake microphone, checks looping playback, and checks that the WAV and MP3 exports decode and play.
