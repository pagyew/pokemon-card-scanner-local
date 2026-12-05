import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export function score({ before, after, browser }, timeline, paintingFor) {
  const edges = browser.frames.edges
  const visible = edges.find(edge => !edge.black)
  if (!visible) throw new Error('The clip never reached the browser camera.')
  const ending = edges.findLast(edge => edge.black && edge.epoch > visible.epoch + 100
    && Math.abs(edge.streamTime - visible.streamTime - timeline.content_seconds) < 0.4)
  if (!ending) throw new Error('The natural end marker was not observed.')
  const scale = (ending.epoch - visible.epoch) / timeline.content_seconds
  if (scale < 960 || scale > 1040) throw new Error(`Camera playback drift: ${scale.toFixed(1)} ms/s.`)
  const windows = timeline.samples.map(sample => ({
    start: visible.epoch + sample.start_at * scale, end: visible.epoch + sample.end_at * scale,
  }))
  const captures = browser.frames.requestCaptures
  if (browser.scans.length !== captures.length) throw new Error('The canvas trace does not cover every scan request.')
  const scans = browser.scans.map((scan, i) => {
    const capture = captures[i]
    if (Math.abs(scan.at - capture.requestEpoch) > 300 || !capture.source) {
      throw new Error('A scan request has no aligned camera frame timestamp.')
    }
    const at = visible.epoch + (capture.source.streamTime - visible.streamTime) * scale
    return { ...scan, captured: Math.round(at * 1000) / 1000 }
  })
  const writes = new Map()
  for (const write of [...browser.writes].sort((a, b) => a.at - b.at)) {
    const id = write.copy?.id
    if (!id) continue
    const causal = scans.findLast(scan => scan.at < write.at && scan.respondedAt <= write.at + 40)
    const interval = causal ? windows.findIndex(({ start, end }) => causal.captured >= start && causal.captured < end) : -1
    if (!writes.has(id)) writes.set(id, [])
    writes.get(id).push({ interval, write })
  }
  const already = new Set(before.map(row => row.id))
  const assigned = new Map()
  let unmatched = 0
  for (const row of after) {
    if (already.has(row.id)) continue
    const events = writes.get(row.id) || []
    const added = events.find(event => event.write.kind === 'write')
    if (!added || added.interval === -1) {
      unmatched++
      continue
    }
    if (!assigned.has(added.interval)) assigned.set(added.interval, [])
    assigned.get(added.interval).push({ row, matching: events.filter(event => event.interval === added.interval) })
  }
  const results = timeline.samples.map((sample, index) => {
    const printing = sample.expected_printing_id
    const painting = paintingFor(printing)
    const { start, end } = windows[index]
    let exact = 0
    let art = 0
    let wrong = 0
    let firstExact = Infinity
    const wrongIdentityCounts = new Map()
    const records = []
    for (const { row, matching } of assigned.get(index) || []) {
      const { printing_id, painting_id } = matching.at(-1).write.copy
      records.push({ printing_id, painting_id })
      if (printing_id === printing && row.printing_id === printing) {
        exact++
        for (const event of matching) {
          if (event.write.copy.printing_id === printing) firstExact = Math.min(firstExact, event.write.respondedAt - start)
        }
      } else if (printing_id == null && painting_id === painting) art++
      else {
        wrong++
        const identity = printing_id || painting_id
        wrongIdentityCounts.set(identity, (wrongIdentityCounts.get(identity) || 0) + 1)
      }
    }
    return {
      id: sample.id, language: sample.language, expected_printing_id: printing, expected_painting_id: painting,
      final: exact ? 'exact' : art ? 'art_only' : wrong ? 'wrong' : 'no_add',
      exact_elapsed_ms: Number.isFinite(firstExact) ? Math.round(firstExact) : null,
      new_exact: exact, new_art: art, wrong,
      extra_copies: Math.max(0, exact + art - 1) + [...wrongIdentityCounts.values()].reduce((sum, n) => sum + Math.max(0, n - 1), 0),
      scans: scans.filter(scan => scan.captured >= start && scan.captured < end).length,
      records,
    }
  })
  return { unmatched, results }
}

const [work, label, catalog] = process.argv.slice(2)
if (!work || !/^[\w.-]+$/.test(label || '') || !catalog) {
  throw new Error('Usage: node score.mjs <working-directory> <run-label> <catalog.sqlite3>')
}
const reports = readdirSync(work).filter(file => file.startsWith(label + '-') && file.endsWith('-capture.json')).sort()
if (!reports.length) throw new Error('No browser captures for label.')
const db = new DatabaseSync(catalog, { readOnly: true })
try {
  const expected = db.prepare('SELECT painting_id FROM cards WHERE printing_id=?')
  for (const file of reports) {
    const record = JSON.parse(readFileSync(join(work, file), 'utf8'))
    const timeline = JSON.parse(readFileSync(join(work, 'fixtures', record.clip + '.json'), 'utf8'))
    if (record.manifest_sha256 !== timeline.manifest_sha256) throw new Error('Manifest revision mismatch in ' + file)
    const result = score(record, timeline, printing => {
      const data = expected.get(printing)
      if (!data) throw new Error('Missing ground truth printing: ' + printing)
      return data.painting_id || 'print:' + printing
    })
    process.stdout.write(JSON.stringify({ clip: record.clip, ...result }) + '\n')
  }
} finally { db.close() }
