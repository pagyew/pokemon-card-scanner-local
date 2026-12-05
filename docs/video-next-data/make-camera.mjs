import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { finished } from 'node:stream/promises'
import { once } from 'node:events'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [recording, work] = process.argv.slice(2)
const root = work ? resolve(work) : dirname(fileURLToPath(import.meta.url))
const manifest = await readFile(join(root, 'manifest.json'))
const checksum = createHash('sha256').update(manifest).digest('hex')
const frozen = readFileSync(join(root, 'manifest.sha256'), 'utf8').trim().split(/\s+/)[0]
if (checksum !== frozen) throw new Error('Ground truth is not frozen.')
const clip = JSON.parse(manifest).clips[recording]
if (!clip) throw new Error('Provide a clip ID from manifest.json.')
const FPS = 15
const WIDTH = 720
const HEIGHT = 1280
const frameSize = WIDTH * HEIGHT * 3 / 2
const startGuard = 24
const endGuard = 36
const frameMarker = Buffer.from('FRAME\n')
const black = Buffer.alloc(frameSize, 128)
black.fill(16, 0, WIDTH * HEIGHT)
const [x, y, w, h] = clip.crop_xywh
const source = join(root, clip.video)
const filter = `crop=${w}:${h}:${x}:${y},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,`
  + `pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}`
const outputDir = join(root, 'fixtures')
await mkdir(outputDir, { recursive: true })
const output = join(outputDir, recording + '.y4m')
const partial = output + '.tmp'
const media = spawn('ffmpeg', [
  '-v', 'error', '-nostdin', '-threads', '2', '-ss', String(clip.source_start_s),
  '-i', source, '-t', String(clip.source_end_s - clip.source_start_s), '-an', '-vf', filter,
  '-pix_fmt', 'yuv420p', '-threads', '1', '-f', 'rawvideo', '-',
], { stdio: ['ignore', 'pipe', 'inherit'] })
const mediaExit = once(media, 'close')
const target = createWriteStream(partial)
let count = 0
try {
  function write(bytes) { return target.write(bytes) ? undefined : once(target, 'drain') }
  async function frame(bytes) { await write(frameMarker); await write(bytes) }
  await write(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F${FPS}:1 Ip A1:1 C420jpeg\n`)
  for (let i = 0; i < startGuard; i++) await frame(black)
  let buffer = Buffer.allocUnsafe(frameSize)
  let used = 0
  for await (const chunk of media.stdout) {
    for (let offset = 0; offset < chunk.length;) {
      const remaining = Math.min(frameSize - used, chunk.length - offset)
      chunk.copy(buffer, used, offset, offset + remaining)
      offset += remaining
      used += remaining
      if (used === frameSize) {
        await frame(buffer)
        buffer = Buffer.allocUnsafe(frameSize)
        used = 0
        count++
      }
    }
  }
  const [code] = await mediaExit
  if (code !== 0 || !count || used) throw new Error('Could not decode the complete natural cut.')
  for (let i = 0; i < endGuard; i++) await frame(black)
  target.end()
  await finished(target)
  await rename(partial, output)
} catch (error) {
  media.kill()
  target.destroy()
  await rm(partial, { force: true })
  throw error
}

const metadata = {
  manifest_sha256: checksum,
  duration: (count + startGuard + endGuard) / FPS,
  content_seconds: count / FPS,
  clip,
  samples: clip.samples.map(sample => ({
    ...sample, start_at: sample.start_s - clip.source_start_s, end_at: sample.end_s - clip.source_start_s,
  })),
}
await writeFile(join(outputDir, recording + '.json'), JSON.stringify(metadata, null, 2) + '\n')
