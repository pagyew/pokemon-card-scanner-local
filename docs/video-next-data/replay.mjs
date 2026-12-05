import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium } from '@playwright/test'
import { parseArgs } from 'node:util'

const scriptDir = fileURLToPath(new URL('.', import.meta.url))
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    work: { type: 'string' }, 'data-dir': { type: 'string' }, label: { type: 'string' },
    http: { type: 'string' }, https: { type: 'string' },
  },
})
if (!values.work || !values['data-dir'] || !values.label || !values.http || !values.https) {
  throw new Error('Provide --work, --data-dir, --label, --http and --https, followed by any clip IDs.')
}
const root = realpathSync(values.work)
const dataDir = realpathSync(values['data-dir'])
const collection = join(dataDir, 'collection.sqlite3')
if (!relative(root, dataDir) || relative(root, dataDir).startsWith('..') || lstatSync(collection).isSymbolicLink()) {
  throw new Error('The scratch collection SQLite must be an ordinary file within a data subdirectory of --work.')
}
if (!/^[\w.-]+$/.test(values.label)) throw new Error('Invalid run label.')
function checkPort(value) {
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error('Invalid localhost port.')
  return Number(value)
}
const desktop = 'http://127.0.0.1:' + checkPort(values.http)
const origin = 'https://127.0.0.1:' + checkPort(values.https)
const manifestBytes = readFileSync(join(root, 'manifest.json'))
const manifest = JSON.parse(manifestBytes)
const expected = readFileSync(join(root, 'manifest.sha256'), 'utf8').trim().split(/\s+/)[0]
if (createHash('sha256').update(manifestBytes).digest('hex') !== expected) {
  throw new Error('The frozen manifest SHA-256 does not match.')
}
const statusResponse = await fetch(desktop + '/api/status')
if (!statusResponse.ok) throw new Error('The desktop server did not respond.')
const status = await statusResponse.json()
if (status.model_state !== 'ready' || status.scan_language || status.duplicate_policy !== 'all') {
  throw new Error('Wait for a ready model. Then use automatic language and the default duplicate policy.')
}

function readCopies() {
  const db = new DatabaseSync(collection, { readOnly: true })
  try { return db.prepare('SELECT id, created, printing_id, painting_id, language FROM copies ORDER BY created,id').all() }
  finally { db.close() }
}
if (readCopies().length) throw new Error('Start each version on a new, empty comparison collection.')
const observer = readFileSync(join(scriptDir, 'camera-observation.template.js'), 'utf8')
for (const clip of positionals.length ? positionals : Object.keys(manifest.clips)) {
  if (!Object.hasOwn(manifest.clips, clip)) throw new Error('Unknown clip ' + clip)
  const camera = resolve(root, 'fixtures', clip + '.y4m')
  const timeline = JSON.parse(readFileSync(camera.replace(/\.y4m$/, '.json'), 'utf8'))
  if (!existsSync(camera) || timeline.manifest_sha256 !== expected) throw new Error('Fixture revision mismatch.')
  const before = readCopies()
  const browser = await chromium.launch({ args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-video-capture=' + camera,
  ] })
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 },
      deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Mobile Safari/537.36',
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const source = observer.replace('__ORIGIN__', JSON.stringify(origin))
      .replace('__DESKTOP__', JSON.stringify(desktop)).replace('__TIMELINE__', JSON.stringify(timeline))
    const observe = new Function('return (' + source + ')')()
    const result = await observe(page)
    if (result.pageErrors.length || result.scans.some(scan => scan.language !== '')) {
      throw new Error('The browser did not run with the declared protocol.')
    }
    const report = { manifest_sha256: expected, before, after: readCopies(), browser: result, clip }
    writeFileSync(join(root, values.label + '-' + clip + '-capture.json'), JSON.stringify(report) + '\n')
    process.stdout.write(clip + '\n')
  } finally { await browser.close() }
}
