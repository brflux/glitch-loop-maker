import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixtures = path.join(root, 'tests', 'fixtures')
const artifacts = '/opt/cursor/artifacts'
const url = 'http://127.0.0.1:4173/glitch-loop-maker/'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-y', ...args], { stdio: 'pipe' })
}

function writeWav(file, sampleAt) {
  const sampleRate = 44100
  const seconds = 1
  const frames = sampleRate * seconds
  const dataSize = frames * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < frames; i++) {
    const sample = sampleAt(i / sampleRate)
    buffer.writeInt16LE(sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), 44 + i * 2)
  }
  fs.writeFileSync(file, buffer)
}

function makeFixtures() {
  fs.mkdirSync(fixtures, { recursive: true })
  const wav = path.join(fixtures, 'tone.wav')
  writeWav(wav, (t) => (t < 0.5 ? 0 : Math.sin(2 * Math.PI * 440 * t) * 0.6))
  writeWav(path.join(fixtures, 'busy.wav'), (t) => Math.sin(2 * Math.PI * 220 * t) * 0.55)
  ffmpeg(['-i', wav, '-c:a', 'libmp3lame', path.join(fixtures, 'tone.mp3')])
  ffmpeg(['-i', wav, '-c:a', 'flac', path.join(fixtures, 'tone.flac')])
  try {
    ffmpeg(['-i', wav, '-c:a', 'libvorbis', path.join(fixtures, 'tone.ogg')])
  } catch {
    ffmpeg(['-i', wav, '-c:a', 'libopus', path.join(fixtures, 'tone.ogg')])
  }
  ffmpeg(['-i', wav, '-c:a', 'aac', path.join(fixtures, 'tone.m4a')])
}

function assertFfmpegPlays(file) {
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: 'pipe' })
}

function readWavInfo(file) {
  const buf = fs.readFileSync(file)
  assert(buf.toString('ascii', 0, 4) === 'RIFF', `${file} is not a RIFF file`)
  assert(buf.toString('ascii', 8, 12) === 'WAVE', `${file} is not a WAVE file`)
  const channels = buf.readUInt16LE(22)
  const rate = buf.readUInt32LE(24)
  const bits = buf.readUInt16LE(34)
  assert(bits === 16, `${file} is not 16-bit PCM`)
  const dataSize = buf.readUInt32LE(40)
  return { channels, rate, duration: dataSize / (channels * 2) / rate, bytes: buf.length }
}

async function waitReady(page) {
  await page.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true', null, {
    timeout: 15000,
  })
  await page.waitForFunction(() => document.querySelector('#app')?.dataset.busy === 'false', null, {
    timeout: 15000,
  })
}

async function waitRender(page) {
  const before = await page.locator('#app').getAttribute('data-render')
  await page.waitForFunction(
    (prev) => {
      const app = document.querySelector('#app')
      return !!app && app.dataset.render !== prev && app.dataset.busy === 'false'
    },
    before,
    { timeout: 15000 },
  )
}

async function openPage(browser, width = 1280, height = 860) {
  const context = await browser.newContext({
    viewport: { width, height },
    permissions: ['microphone'],
    acceptDownloads: true,
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(url)
  await waitReady(page)
  return { context, page, errors }
}

async function settle(page) {
  await page.waitForTimeout(90)
  await page.waitForFunction(() => document.querySelector('#app')?.dataset.busy === 'false', null, {
    timeout: 15000,
  })
}

async function poke(page, selector, value) {
  await page.locator(selector).evaluate((el, next) => {
    el.value = String(next)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
  await settle(page)
}

async function chooseOp(page, op) {
  const current = await page.locator('.step').first().getAttribute('data-op')
  if (current === op) return
  const before = await page.locator('#app').getAttribute('data-render')
  await page.click(`#op-${op}`)
  await page.waitForFunction(
    (prev) => {
      const app = document.querySelector('#app')
      return !!app && app.dataset.render !== prev && app.dataset.busy === 'false'
    },
    before,
    { timeout: 15000 },
  )
}

async function setParam(page, name, value) {
  const input = page.locator(`#inspector input[data-param="${name}"]`)
  if ((await input.count()) === 0) return
  await poke(page, `#inspector input[data-param="${name}"]`, value)
}

async function prepareSingleSlice(page, op) {
  if (await page.locator('#sync').isChecked()) {
    await page.locator('#sync').uncheck()
    await waitRender(page)
  }
  await poke(page, '#slices', 1)
  await chooseOp(page, op)
  if (op === 'pitch') await setParam(page, 'semitones', 12)
  if (op === 'gate') await setParam(page, 'gate', 0.65)
  if (op === 'crush') {
    await setParam(page, 'bits', 8)
    await setParam(page, 'downsample', 4)
  }
  if (op === 'dirt') await setParam(page, 'drive', 0.55)
  if (op === 'stut' || op === 'rep') await setParam(page, 'repeats', 4)
  if (op === 'scatter') await setParam(page, 'grainMs', 40)
  if (op === 'sweep') {
    await setParam(page, 'sweepStart', 200)
    await setParam(page, 'sweepEnd', 8000)
    const lowpass = page.locator('[data-sweep="lowpass"]')
    if ((await lowpass.getAttribute('aria-pressed')) !== 'true') {
      await lowpass.click()
      await waitRender(page)
    }
  }
}

async function cyclePeak(page) {
  return page.evaluate(() => {
    const buffer = window.__glitch.cycle()
    if (!buffer) return 0
    const data = buffer.getChannelData(0)
    let peak = 0
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
    return peak
  })
}

async function importFile(page, file) {
  const before = await page.locator('#app').getAttribute('data-render')
  await page.setInputFiles('#file-input', file)
  await page.waitForFunction(
    (prev) => {
      const app = document.querySelector('#app')
      return !!app && app.dataset.render !== prev && app.dataset.busy === 'false'
    },
    before,
    { timeout: 15000 },
  )
}

async function decodeInPage(page, file) {
  const b64 = fs.readFileSync(file).toString('base64')
  return page.evaluate(async (payload) => {
    const bin = atob(payload)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const ctx = new AudioContext()
    const audio = await ctx.decodeAudioData(bytes.buffer.slice(0))
    const data = audio.getChannelData(0)
    const rmsRange = (fromRatio, toRatio) => {
      const from = Math.floor(data.length * fromRatio)
      const to = Math.max(from + 1, Math.floor(data.length * toRatio))
      let sum = 0
      for (let i = from; i < to; i++) sum += data[i] * data[i]
      return Math.sqrt(sum / (to - from))
    }
    const result = {
      duration: audio.duration,
      rms: rmsRange(0, 1),
      first: rmsRange(0, 0.4),
      last: rmsRange(0.6, 1),
    }
    await ctx.close()
    return result
  }, b64)
}

async function exportFile(page, kind, dest) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.click(kind === 'wav' ? '#btn-wav' : '#btn-mp3'),
  ])
  await download.saveAs(dest)
  return dest
}

async function run() {
  makeFixtures()
  fs.mkdirSync(artifacts, { recursive: true })
  const server = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    { cwd: root, stdio: 'inherit' },
  )
  server.on('exit', (code) => {
    if (code && code !== 0 && code !== 143 && code !== 130) {
      console.error(`Preview server exited early (${code})`)
    }
  })
  let browser
  try {
    await waitForServer(url)
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--no-sandbox',
        '--disable-dev-shm-usage',
      ],
    })

    await testSeedAndLoop(browser)
    await testImportFormats(browser)
    await testGlitchAndExport(browser)
    await testRecord(browser)
    await testDrop(browser)
    await testScreenshots(browser)
    await testPhone(browser)
    console.log('All smoke checks passed.')
  } finally {
    await browser?.close()
    server.kill('SIGTERM')
  }
}

async function waitForServer(target) {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(target)
      if (response.ok) return
    } catch {
      /* server still booting */
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Preview server did not start at ${target}`)
}

async function testSeedAndLoop(browser) {
  const { context, page, errors } = await openPage(browser)
  try {
    await page.fill('#seed-input', '42')
    await page.click('#btn-seed-apply')
    await waitRender(page)
    const params = await page.evaluate(() => window.__glitch.params())
    const ops = params.map((step) => step.op)
    assert(ops.length >= 8, `expected a sliced loop, got ${ops.length} steps`)
    assert(new Set(ops).size > 1, 'seed 42 did not create a varied pattern')

    await page.reload()
    await waitReady(page)
    const reloaded = await page.evaluate(() => window.__glitch.params())
    assert(JSON.stringify(reloaded) === JSON.stringify(params), 'seed did not recreate the pattern after reload')

    const beforeMutate = await page.evaluate(() => window.__glitch.params())
    await page.click('#btn-mutate')
    await waitRender(page)
    const mutated = await page.evaluate(() => window.__glitch.params())
    assert(JSON.stringify(mutated) !== JSON.stringify(beforeMutate), 'mutate did not change the pattern')
    await page.click('#btn-undo')
    await waitRender(page)
    const undone = await page.evaluate(() => window.__glitch.params())
    assert(JSON.stringify(undone) === JSON.stringify(beforeMutate), 'undo did not restore the pattern')

    const box = await page.locator('#wave-play').boundingBox()
    assert(box, 'waveform missing')
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width - 4, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.55, y, { steps: 8 })
    await page.mouse.up()
    await settle(page)
    const regionEnd = Number(await page.locator('#app').getAttribute('data-region-end'))
    const duration = Number(await page.locator('#app').getAttribute('data-duration'))
    assert(regionEnd < duration - 0.4, `region drag did not shrink the loop (${regionEnd} of ${duration})`)

    await page.click('#btn-play')
    await page.waitForFunction(() => document.querySelector('#app')?.dataset.playing === 'true')
    await page.waitForTimeout(350)
    const first = Number(await page.locator('#app').getAttribute('data-playhead'))
    await page.waitForTimeout(450)
    const second = Number(await page.locator('#app').getAttribute('data-playhead'))
    assert(second > first, `playhead did not advance (${first} -> ${second})`)
    await page.waitForTimeout(6000)
    assert(
      (await page.locator('#app').getAttribute('data-playing')) === 'true',
      'playback stopped instead of looping',
    )
    await page.click('#btn-play')
    await page.waitForFunction(() => document.querySelector('#app')?.dataset.playing === 'false')
    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('seed, undo, region, and loop playback ok')
  } finally {
    await context.close()
  }
}

async function testImportFormats(browser) {
  const { context, page, errors } = await openPage(browser)
  try {
    for (const name of ['tone.wav', 'tone.mp3', 'tone.ogg', 'tone.flac', 'tone.m4a']) {
      await importFile(page, path.join(fixtures, name))
      const source = await page.locator('#source-name').textContent()
      assert(source === name, `source name is ${source}, expected ${name}`)
      const duration = Number(await page.locator('#app').getAttribute('data-duration'))
      assert(duration > 0.75 && duration < 1.35, `${name} duration ${duration} is not about 1s`)
      const drawn = await page.locator('#wave-static').evaluate((canvas) => {
        const ctx = canvas.getContext('2d')
        if (!ctx) return 0
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
        let count = 0
        for (let i = 3; i < data.length; i += 32) if (data[i] > 8) count += 1
        return count
      })
      assert(drawn > 10, `${name} did not draw a waveform`)
    }
    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('wav, mp3, ogg, flac, and m4a import ok')
  } finally {
    await context.close()
  }
}

async function testGlitchAndExport(browser) {
  const { context, page, errors } = await openPage(browser)
  try {
    await importFile(page, path.join(fixtures, 'busy.wav'))
    await poke(page, '#volume', 1)
    await poke(page, '#wet', 1)
    await page.locator('#repeats').fill('1')
    await page.locator('#repeats').blur()

    const peaks = {}
    for (const op of ['thru', 'rev', 'stut', 'rep', 'gate', 'pitch', 'stop', 'crush', 'dirt', 'sweep', 'scatter', 'skip']) {
      await prepareSingleSlice(page, op)
      peaks[op] = await cyclePeak(page)
    }
    for (const op of ['thru', 'rev', 'stut', 'rep', 'gate', 'pitch', 'stop', 'crush', 'dirt', 'sweep', 'scatter']) {
      assert(peaks[op] > 0.02, `${op} was silent (peak ${peaks[op]})`)
    }
    assert(peaks.skip < 0.005, `skip still made sound (peak ${peaks.skip})`)

    await importFile(page, path.join(fixtures, 'tone.wav'))
    await poke(page, '#wet', 1)
    await prepareSingleSlice(page, 'rev')
    const revWav = path.join(fixtures, 'rev.wav')
    const revMp3 = path.join(fixtures, 'rev.mp3')
    await exportFile(page, 'wav', revWav)
    await exportFile(page, 'mp3', revMp3)
    const revInfo = readWavInfo(revWav)
    assert(revInfo.duration > 0.75 && revInfo.duration < 1.35, `rev wav duration ${revInfo.duration}`)
    assertFfmpegPlays(revWav)
    assertFfmpegPlays(revMp3)
    const revHeard = await decodeInPage(page, revWav)
    const revMp3Heard = await decodeInPage(page, revMp3)
    assert(revHeard.first > revHeard.last * 3, `reverse wav was not reversed (${revHeard.first} vs ${revHeard.last})`)
    assert(revMp3Heard.first > revMp3Heard.last * 2, `reverse mp3 was not reversed (${revMp3Heard.first} vs ${revMp3Heard.last})`)
    assert(revHeard.rms > 0.02 && revMp3Heard.rms > 0.02, 'export was silent')

    await poke(page, '#wet', 0)
    const dryWav = path.join(fixtures, 'dry.wav')
    await exportFile(page, 'wav', dryWav)
    const dryHeard = await decodeInPage(page, dryWav)
    assert(dryHeard.last > dryHeard.first * 3, `dry export did not keep the original (${dryHeard.first} vs ${dryHeard.last})`)

    await prepareSingleSlice(page, 'thru')
    await poke(page, '#wet', 1)
    const thruWav = path.join(fixtures, 'thru.wav')
    await exportFile(page, 'wav', thruWav)
    const thruHeard = await decodeInPage(page, thruWav)
    assert(thruHeard.last > thruHeard.first * 3, `thru export was not the original (${thruHeard.first} vs ${thruHeard.last})`)
    assert(!fs.readFileSync(thruWav).equals(fs.readFileSync(revWav)), 'thru and reverse exports were identical')

    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('glitch ops plus wav and mp3 export ok', peaks)
  } finally {
    await context.close()
  }
}

async function testRecord(browser) {
  const { context, page, errors } = await openPage(browser)
  try {
    await page.click('#btn-rec')
    await page.waitForFunction(() => Number(document.querySelector('#app')?.dataset.level || 0) > 0.01, null, {
      timeout: 8000,
    })
    assert(await page.locator('#meter').isVisible(), 'level meter hidden while recording')
    await page.waitForTimeout(900)
    await page.click('#btn-rec')
    await page.waitForFunction(() => (document.querySelector('#source-name')?.textContent || '').startsWith('Recording'))
    const duration = Number(await page.locator('#app').getAttribute('data-duration'))
    assert(duration > 0.45, `recording too short (${duration}s)`)
    await poke(page, '#wet', 0)
    await poke(page, '#volume', 1)
    await page.locator('#repeats').fill('1')
    await page.locator('#repeats').blur()
    const wav = path.join(fixtures, 'mic.wav')
    const mp3 = path.join(fixtures, 'mic.mp3')
    await exportFile(page, 'wav', wav)
    await exportFile(page, 'mp3', mp3)
    assertFfmpegPlays(wav)
    assertFfmpegPlays(mp3)
    const heard = await decodeInPage(page, wav)
    const heardMp3 = await decodeInPage(page, mp3)
    assert(heard.rms > 0.01, `mic wav was silent (${heard.rms})`)
    assert(heardMp3.rms > 0.01, `mic mp3 was silent (${heardMp3.rms})`)
    assert(heard.duration > 0.4, `mic wav duration ${heard.duration}`)
    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('microphone recording and export ok', { duration, rms: heard.rms })
  } finally {
    await context.close()
  }
}

async function testDrop(browser) {
  const { context, page, errors } = await openPage(browser)
  try {
    const b64 = fs.readFileSync(path.join(fixtures, 'tone.wav')).toString('base64')
    const before = await page.locator('#app').getAttribute('data-render')
    await page.evaluate((payload) => {
      const bin = atob(payload)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const file = new File([bytes], 'dropped.wav', { type: 'audio/wav' })
      const transfer = new DataTransfer()
      transfer.items.add(file)
      window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }, b64)
    await page.waitForFunction(
      (prev) => {
        const app = document.querySelector('#app')
        return !!app && app.dataset.render !== prev && app.dataset.busy === 'false'
      },
      before,
      { timeout: 15000 },
    )
    assert((await page.locator('#source-name').textContent()) === 'dropped.wav', 'drop did not load the file')
    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('drag and drop import ok')
  } finally {
    await context.close()
  }
}

async function testScreenshots(browser) {
  const { context, page } = await openPage(browser, 1280, 860)
  try {
    await page.fill('#seed-input', '186040')
    await page.click('#btn-seed-apply')
    await waitRender(page)
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    )
    assert(!desktopOverflow, 'desktop layout overflows horizontally')
    fs.mkdirSync(artifacts, { recursive: true })
    await page.screenshot({ path: path.join(artifacts, 'glitch-loop-maker.png'), fullPage: true })
    await page.setViewportSize({ width: 834, height: 1112 })
    await page.waitForTimeout(200)
    const tabletOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    )
    assert(!tabletOverflow, 'tablet layout overflows horizontally')
    await page.screenshot({ path: path.join(artifacts, 'glitch-loop-maker-tablet.png'), fullPage: true })
    console.log('screenshots saved')
  } finally {
    await context.close()
  }
}

async function testPhone(browser) {
  const { context, page, errors } = await openPage(browser, 390, 844)
  try {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
    )
    assert(!overflow, 'iPhone layout overflows horizontally')
    const fileDisplay = await page.locator('#file-input').evaluate((el) => getComputedStyle(el).display)
    assert(fileDisplay !== 'none', 'file input is display:none, so iOS will ignore Import')
    const fontSize = await page.locator('#bpm').evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
    assert(fontSize >= 16, `BPM field is ${fontSize}px and iOS will zoom the page`)
    await page.click('#btn-play')
    await page.waitForFunction(() => document.querySelector('#app')?.dataset.playing === 'true')
    await page.click('#btn-play')
    await page.click('#btn-random')
    await waitRender(page)
    const randomBox = await page.locator('#btn-random').boundingBox()
    assert(randomBox && randomBox.width > 40 && randomBox.y < 844, 'Randomize is off screen')
    await page.screenshot({ path: path.join(artifacts, 'glitch-loop-maker-iphone.png'), fullPage: true })
    assert(errors.length === 0, `page errors:\n${errors.join('\n')}`)
    console.log('iPhone layout ok')
  } finally {
    await context.close()
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})
