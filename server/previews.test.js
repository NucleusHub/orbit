import test, { before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readdir, chmod, utimes, copyFile, stat } from 'node:fs/promises'
import express from 'express'
import sharp from 'sharp'
import { config, previewKind, parseMtree, getPreview, sendPreview, forgetPreviews, prune, PreviewError } from './previews.js'

const has = (cmd, ...args) => !spawnSync(cmd, args).error
const skipTar = !has('bsdtar', '--version') && 'bsdtar is not installed'
const skipOffice = !has('soffice', '--version') && 'LibreOffice is not installed'
const skipExif = !has('exiftool', '-ver') && 'exiftool is not installed'

let base, server, url, source
before(async () => {
  const app = express()
  app.get('/preview', (_req, res, next) => sendPreview(res, source).catch(next))
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }))
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done) })
  url = `http://127.0.0.1:${server.address().port}/preview`
})
after(() => server.close())

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'orbit-previews-'))
  // As root the converters run as nobody, who has to get in.
  await chmod(base, 0o755)
  Object.assign(config, { dir: `${base}/cache`, work: `${base}/work`, maxBytes: 1e9, maxSource: 1e9 })
})

const from = (file, key = file) => {
  const s = { key, filename: path.basename(file), size: 10, fetched: 0, fetch: async (to) => { s.fetched++; await copyFile(file, to) } }
  return s
}

async function zip() {
  await mkdir(`${base}/in/složka`, { recursive: true })
  await writeFile(`${base}/in/složka/dopis 1.txt`, 'hello')
  spawnSync('bsdtar', ['-a', '-cf', `${base}/a.zip`, '-C', `${base}/in`, 'složka'], { env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' } })
  return `${base}/a.zip`
}

test('knows which files need a preview made', () => {
  assert.equal(previewKind('Old Show.PPS'), 'pdf')
  assert.equal(previewKind('table.xlsx'), 'pdf')
  assert.equal(previewKind('DSC_1.NEF'), 'image')
  assert.equal(previewKind('a.tar.gz'), 'archive')
  for (const name of ['a.pdf', 'a.jpg', 'a.txt', 'zip', '', undefined]) assert.equal(previewKind(name), undefined)
})

test('reads odd names from an archive listing', () => {
  assert.deepEqual(parseMtree('#mtree\n. type=dir\n./slo\\305\\276ka type=dir\n./slo\\305\\276ka/a\\040b.txt type=file size=5\n'), [
    { path: 'složka', dir: true, size: 0 },
    { path: 'složka/a b.txt', dir: false, size: 5 },
  ])
})

test('lists an archive once and keeps the result', { skip: skipTar }, async () => {
  source = from(await zip())
  const [res] = await Promise.all([fetch(url), fetch(url)])
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).entries.filter((e) => !e.dir), [{ path: 'složka/dopis 1.txt', dir: false, size: 5 }])
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(source.fetched, 1)
  assert.equal((await fetch(url, { headers: { 'If-None-Match': head.headers.get('etag'), 'Cache-Control': 'max-age=0' } })).status, 304)
  assert.deepEqual(await readdir(config.work), [])
  assert.equal((await stat(config.dir)).mode & 0o777, 0o700)
})

test('a broken or oversized file gives an error and leaves nothing behind', { skip: skipTar }, async () => {
  await writeFile(`${base}/bad.zip`, 'not a zip')
  await assert.rejects(getPreview(from(`${base}/bad.zip`)), (e) => e instanceof PreviewError && e.status === 422)
  assert.deepEqual(await readdir(config.work), [])
  assert.deepEqual(await readdir(config.dir).catch(() => []), [])
  config.maxSource = 5
  await assert.rejects(getPreview(from(`${base}/bad.zip`)), { status: 413 })
  await writeFile(`${base}/x.ai`, '%!PS')
  config.maxSource = 1e9
  await assert.rejects(getPreview(from(`${base}/x.ai`)), { status: 422 })
})

test('an Illustrator file is served as the PDF it contains', async () => {
  await writeFile(`${base}/Logo é.ai`, '%PDF-1.5 …')
  source = from(`${base}/Logo é.ai`)
  const res = await fetch(url)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.match(res.headers.get('content-disposition'), /Logo%20%C3%A9\.pdf$/)
})

test('previews are dropped with their file, by age and by size', { skip: skipTar }, async () => {
  const file = await zip()
  for (const key of ['a', 'b', 'c']) await getPreview(from(file, key))
  await forgetPreviews(['a', 'missing'])
  assert.equal((await readdir(config.dir)).length, 2)
  const { file: old } = await getPreview(from(file, 'b'))
  const past = new Date(Date.now() - config.maxAgeMs - 1000)
  await utimes(old, past, past)
  await prune()
  assert.equal((await readdir(config.dir)).length, 1)
  config.maxBytes = 1
  await prune()
  assert.equal((await readdir(config.dir)).length, 0)
})

test('turns a document into a PDF', { skip: skipOffice, timeout: 100_000 }, async () => {
  await writeFile(`${base}/a.rtf`, '{\\rtf1 Hello}')
  await writeFile(`${base}/b.rtf`, '{\\rtf1 World}')
  const made = await Promise.all(['a', 'b'].map((n) => getPreview(from(`${base}/${n}.rtf`))))
  for (const { file } of made) assert.ok((await stat(file)).size > 1000)
})

test('finds the picture in a RAW photo and turns it upright', { skip: skipExif }, async () => {
  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } }).jpeg().toFile(`${base}/small.jpg`)
  // A DNG is a TIFF, so a small one can be put together here.
  await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } }).tiff().toFile(`${base}/a.dng`)
  spawnSync('exiftool', ['-q', '-overwrite_original', '-n', '-Orientation=6', `-PreviewImage<=${base}/small.jpg`, `${base}/a.dng`])
  const { file } = await getPreview(from(`${base}/a.dng`))
  const { width, height } = await sharp(file).metadata()
  assert.deepEqual([width, height], [20, 40])
})
