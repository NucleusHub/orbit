import test, { before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink, readdir } from 'node:fs/promises'
import express from 'express'
import mongoose from 'mongoose'
import Drive from './models/Drive.js'
import Group from './models/Group.js'
import GroupLimits from './models/GroupLimits.js'
import Folder from './models/Folder.js'
import File from './models/File.js'
import router from './routes/drives.js'
import { s3 } from './storage.js'
import { sources, parseMounts, listDrives } from './drives.js'
import { config } from './previews.js'

let base, server, url, me, assigned
const PEOPLE = [{ _id: 'eva', name: 'Eva' }]

before(async () => {
  Object.defineProperty(mongoose.connection, 'db', {
    configurable: true,
    get: () => ({ collection: () => ({ find: () => ({ sort: () => ({ toArray: async () => PEOPLE }) }) }) }),
  })
  Drive.find = () => ({ lean: async () => Object.entries(assigned).map(([_id, members]) => ({ _id, members })) })
  Drive.findById = (_id) => ({ lean: async () => assigned[_id] && { _id, members: assigned[_id] } })
  Drive.updateOne = async ({ _id }, { $set }) => { assigned[_id] = $set.members }

  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { req.profile = me; next() }, router)
  await new Promise((done) => { server = app.listen(0, '127.0.0.1', done) })
  url = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const line = (dev, point, source, options = 'rw') =>
  `40 30 ${dev} / ${point.replaceAll(' ', '\\040')} ${options} shared:5 master:2 - ext4 ${source} rw`

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orbit-drives-')))
  Object.assign(sources, { root: `${base}/drives`, mountinfo: `${base}/mountinfo`, udev: `${base}/udev`, blocks: `${base}/blocks` })
  await mkdir(`${base}/drives/My Disk/photos`, { recursive: true })
  await mkdir(`${base}/drives/My Disk/inner`)
  await mkdir(`${base}/drives/Locked`)
  await mkdir(`${base}/drives/leftover`)
  await mkdir(`${base}/udev`)
  await mkdir(`${base}/blocks/sdc1`, { recursive: true })
  await writeFile(`${base}/blocks/sdc1/dev`, '8:33\n')
  await writeFile(`${base}/udev/b8:17`, 'S:disk\nE:ID_FS_UUID=1111\nE:ID_FS_LABEL=Holiday\n')
  await writeFile(`${base}/udev/b8:33`, 'E:ID_FS_UUID=2222\n')
  await writeFile(`${base}/secret`, 'host secret')
  await writeFile(`${base}/drives/My Disk/a.txt`, 'hello')
  await writeFile(`${base}/drives/My Disk/100% #1?.txt`, 'odd')
  await writeFile(`${base}/drives/My Disk/page.html`, '<script>')
  await writeFile(`${base}/drives/My Disk/inner/private.txt`, 'other drive')
  await symlink(`${base}/secret`, `${base}/drives/My Disk/link`)
  await writeFile(sources.mountinfo, [
    line('8:1', '/', '/dev/sda1'),
    line('8:17', `${base}/drives/My Disk`, '/dev/sdb1'),
    line('0:55', `${base}/drives/Locked`, '/dev/sdc1', 'ro,nosuid'),
    line('8:49', `${base}/drives/My Disk/inner`, '/dev/sdd1'),
  ].join('\n'))
  assigned = {}
  me = { profileId: 'boss', role: 'admin' }
})
test.afterEach(() => rm(base, { recursive: true, force: true }))

const call = async (method, p, body) => {
  const res = await fetch(url + p, {
    method,
    ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) }
}
const drive = async (name) => (await listDrives()).find((d) => d.name === name)
const q = encodeURIComponent
const upload = (id, name, text, dir = '') => {
  const fd = new FormData()
  fd.append('file', new Blob([text]), name)
  return call('POST', `/${id}/upload?path=${q(dir)}`, fd)
}

test('only real mounts below the root count, with escaped names decoded', () => {
  const found = parseMounts([line('8:1', '/drives', '/dev/sda1'), line('8:2', '/drivesX', '/dev/sda2'), line('8:3', '/drives/a b', '/dev/sdb1')].join('\n'), '/drives')
  assert.deepEqual(found.map((m) => m.point), ['/drives/a b'])
})

test('a drive keeps its id wherever it is mounted, and one without a UUID is not assignable', async () => {
  const { id } = await drive('Holiday')
  await writeFile(sources.mountinfo, line('8:17', `${base}/drives/Locked`, '/dev/sdb1'))
  assert.equal((await drive('Holiday')).id, id)
  await rm(`${base}/udev/b8:17`)
  const [unknown] = await listDrives()
  assert.equal(unknown.assignable, false)
  assert.notEqual(unknown.id, id)
  assert.equal((await call('PUT', `/${unknown.id}/members`, { members: { eva: [] } })).status, 409)
})

test('an admin sees every drive; others only what they were assigned, until it is taken away', async () => {
  const { id } = await drive('Holiday')
  const all = await call('GET', '/')
  assert.deepEqual(all.body.drives.map((d) => [d.name, d.readOnly]), [['Holiday', false], ['inner', false], ['Locked', true]])

  me = { profileId: 'eva', role: 'user' }
  assert.deepEqual((await call('GET', '/')).body, { admin: false, drives: [] })
  assert.equal((await call('GET', `/${id}/browse`)).status, 404)
  assert.equal((await call('GET', `/${id}/raw?path=a.txt`)).status, 404)
  assert.equal((await upload(id, 'x.txt', 'x')).status, 404)
  assert.equal((await call('DELETE', `/${id}/item?path=a.txt`)).status, 404)
  assert.equal((await call('GET', '/people')).status, 403)

  me = { profileId: 'boss', role: 'admin' }
  assert.deepEqual((await call('PUT', `/${id}/members`, { members: { eva: ['bogus'], nobody: [] } })).body, { members: { eva: [] } })
  me = { profileId: 'eva', role: 'user' }
  const mine = await call('GET', '/')
  assert.deepEqual(mine.body.drives.map((d) => d.name), ['Holiday'])
  assert.equal(mine.body.drives[0].members, undefined)
  assert.equal((await call('GET', `/${id}/browse`)).status, 200)
  assert.equal((await call('PUT', `/${id}/members`, { members: {} })).status, 403)

  me = { profileId: 'boss', role: 'admin' }
  await call('PUT', `/${id}/members`, { members: {} })
  me = { profileId: 'eva', role: 'user' }
  assert.equal((await call('GET', `/${id}/browse`)).status, 404)
})

test('nothing outside the drive can be reached', async () => {
  const { id } = await drive('Holiday')
  for (const p of ['../../secret', '/../../secret', 'link', 'inner/private.txt', 'a\0', 'photos/../../../secret']) {
    const res = await call('GET', `/${id}/raw?path=${q(p)}`)
    assert.ok([400, 404].includes(res.status), `${p}: ${res.status}`)
  }
  assert.equal((await call('GET', `/${id}/browse?path=inner`)).status, 404)
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'a.txt', name: '../b.txt' })).status, 400)
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'a.txt', folder: 'inner' })).status, 404)
  assert.equal((await call('DELETE', `/${id}/item?path=link`)).status, 400)
  assert.equal((await call('DELETE', `/${id}/item?path=inner`)).status, 409)
  assert.equal((await call('DELETE', `/${id}/item?path=`)).status, 400)
  assert.equal((await call('DELETE', `/${id}/item?path=..`)).status, 400)
  assert.equal(await readFile(`${base}/secret`, 'utf8'), 'host secret')
  assert.equal(await readFile(`${base}/drives/My Disk/inner/private.txt`, 'utf8'), 'other drive')
})

test('files are listed and streamed, with ranges, odd names and sandboxed pages', async () => {
  const { id } = await drive('Holiday')
  const { body } = await call('GET', `/${id}/browse`)
  assert.deepEqual(body.files.map((f) => f.filename), ['100% #1?.txt', 'a.txt', 'page.html'])
  const odd = body.files[0]
  assert.equal(await (await fetch(`${url}/${id}/raw?path=${q(odd._id)}`)).text(), 'odd')
  const part = await fetch(`${url}/${id}/raw?path=a.txt`, { headers: { Range: 'bytes=1-2' } })
  assert.equal(part.status, 206)
  assert.equal(await part.text(), 'el')
  assert.equal((await fetch(`${url}/${id}/raw?path=page.html`)).headers.get('content-security-policy'), 'sandbox')
  assert.equal((await fetch(`${url}/${id}/raw?path=photos`)).status, 404)
})

test('uploads never overwrite and leave nothing behind', async () => {
  const { id } = await drive('Holiday')
  assert.equal((await upload(id, 'a.txt', 'second')).body.filename, 'a (2).txt')
  assert.equal((await upload(id, 'žluť.txt', 'x', 'photos')).body._id, 'photos/žluť.txt')
  assert.equal(await readFile(`${base}/drives/My Disk/a.txt`, 'utf8'), 'hello')
  assert.equal(await readFile(`${base}/drives/My Disk/a (2).txt`, 'utf8'), 'second')
  assert.ok(!(await readdir(`${base}/drives/My Disk`)).some((n) => n.startsWith('.orbit-upload')))
})

test('an upload the client gives up on leaves nothing on the drive', async () => {
  const { id } = await drive('Holiday')
  const ac = new AbortController()
  const body = new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('--b\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\n\r\n' + 'x'.repeat(200_000))) },
  })
  const sent = fetch(`${url}/${id}/upload?path=`, { method: 'POST', body, duplex: 'half', signal: ac.signal, headers: { 'Content-Type': 'multipart/form-data; boundary=b' } })
  await new Promise((r) => setTimeout(r, 200))
  ac.abort()
  await assert.rejects(sent)
  await new Promise((r) => setTimeout(r, 200))
  assert.ok(!(await readdir(`${base}/drives/My Disk`)).some((n) => n.startsWith('.orbit-upload') || n === 'big.bin'))
})

test('folders, renames, moves and deletes work without replacing anything', async () => {
  const { id } = await drive('Holiday')
  assert.equal((await call('POST', `/${id}/folders`, { path: '', name: 'docs' })).body._id, 'docs')
  assert.equal((await call('POST', `/${id}/folders`, { path: '', name: 'docs' })).status, 409)
  assert.equal((await call('POST', `/${id}/folders`, { path: '', name: 'docs', reuse: true })).status, 201)
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'a.txt', name: 'page.html' })).status, 409)
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'a.txt', folder: 'docs' })).body.path, 'docs/a.txt')
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'docs/a.txt', name: 'A.txt' })).body.path, 'docs/A.txt')
  assert.equal((await call('PATCH', `/${id}/item`, { path: 'docs', folder: 'docs' })).status, 400)
  assert.equal((await call('DELETE', `/${id}/item?path=docs`)).status, 200)
  assert.equal((await call('GET', `/${id}/browse?path=docs`)).status, 404)
})

test('a drive mounted read-only refuses every change', async () => {
  const { id } = await drive('Locked')
  assert.equal((await upload(id, 'x.txt', 'x')).status, 403)
  assert.equal((await call('POST', `/${id}/folders`, { path: '', name: 'x' })).status, 403)
  assert.deepEqual(await readdir(`${base}/drives/Locked`), [])
})

test('each right can be taken from a person on its own', async () => {
  const { id } = await drive('Holiday')
  const tries = {
    add: () => upload(id, 'new.txt', 'x'),
    change: () => call('PATCH', `/${id}/item`, { path: 'a.txt', name: 'b.txt' }),
    delete: () => call('DELETE', `/${id}/item?path=page.html`),
  }
  me = { profileId: 'eva', role: 'user' }
  for (const right of Object.keys(tries)) {
    assigned[id] = { eva: [right] }
    assert.equal((await tries[right]()).status, 403, right)
    assert.equal((await call('GET', `/${id}/browse`)).body.can[right], false)
    assigned[id] = { eva: Object.keys(tries).filter((r) => r !== right) }
    assert.ok((await tries[right]()).status < 300, right)
  }
  assigned[id] = { eva: ['add', 'change', 'delete'] }
  assert.equal((await call('GET', `/${id}/browse`)).body.files[0].canEdit, false)
  assert.equal((await fetch(`${url}/${id}/raw?path=b.txt`)).status, 200)
  assert.equal((await call('POST', `/${id}/folders`, { path: '', name: 'n' })).status, 403)
  assert.equal((await call('POST', `/${id}/tidy`, { path: 'photos' })).status, 403)
})

// Orbit's own side of a copy: the storage and the database.
function orbit(t, { limits = [], put } = {}) {
  const stored = []
  t.mock.method(s3, 'send', async (command) => {
    if (command.constructor.name !== 'PutObjectCommand') return {}
    if (put) return put()
    const chunks = []
    for await (const c of command.input.Body) chunks.push(c)
    stored.push({ key: command.input.Key, text: Buffer.concat(chunks).toString() })
    return {}
  })
  const folders = { mine: { _id: 'mine', profileId: 'eva' }, team: { _id: 'team', groupId: 'g1' }, other: { _id: 'other', profileId: 'jan' } }
  t.mock.method(File, 'create', async (doc) => ({ _id: 'f1', ...doc }))
  t.mock.method(Folder, 'findById', async (id) => folders[id] || null)
  t.mock.method(Group, 'find', () => ({ lean: async () => [{ _id: 'g1', memberIds: ['eva'] }] }))
  t.mock.method(GroupLimits, 'find', () => ({ lean: async () => limits }))
  return stored
}
const toOrbit = async (id, body) => {
  const res = await fetch(`${url}/${id}/to-orbit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l))
  return { status: res.status, first: lines[0], last: lines.at(-1) }
}
const onDrive = (name) => readFile(`${base}/drives/My Disk/${name}`, 'utf8').catch(() => null)

test('a copy lands in Orbit like an upload and stays on the drive; a move takes it off', async (t) => {
  const stored = orbit(t)
  const { id } = await drive('Holiday')
  assigned[id] = { eva: ['add', 'change'] }
  me = { profileId: 'eva', role: 'user' }
  const copy = await toOrbit(id, { path: 'a.txt', folderId: 'mine' })
  assert.deepEqual(copy.first, { loaded: 0, total: 5 })
  const { filename, folderId, profileId, size } = copy.last.file
  assert.deepEqual({ filename, folderId, profileId, size }, { filename: 'a.txt', folderId: 'mine', profileId: 'eva', size: 5 })
  assert.equal(await onDrive('a.txt'), 'hello')
  const move = await toOrbit(id, { path: 'a.txt', folderId: 'team', move: true })
  assert.equal(move.last.file.groupId, 'g1')
  assert.equal(await onDrive('a.txt'), null)
  assert.deepEqual(stored.map((s) => [s.key.split('/').slice(0, -1).join('/'), s.text]), [['uploads/eva', 'hello'], ['uploads/group/g1', 'hello']])
})

test('copying respects both ends, and a failed move keeps the file', async (t) => {
  orbit(t, { limits: [{ _id: 'g1', members: { eva: ['add'] } }], put: () => { throw new Error('storage down') } })
  t.mock.method(console, 'error', () => {})
  const { id } = await drive('Holiday')
  assigned[id] = { eva: ['delete'] }
  me = { profileId: 'eva', role: 'user' }
  assert.equal((await toOrbit(id, { path: 'a.txt', move: true })).status, 403)
  assert.equal((await toOrbit(id, { path: 'a.txt', folderId: 'team' })).status, 403)
  assert.equal((await toOrbit(id, { path: 'a.txt', folderId: 'other' })).status, 404)
  assert.equal((await toOrbit(id, { path: 'link' })).status, 400)
  assert.equal((await toOrbit(id, { path: 'inner/private.txt' })).status, 404)
  assigned[id] = { eva: [] }
  assert.equal((await toOrbit(id, { path: 'a.txt', move: true })).last.error, 'Could not store the file in Orbit')
  assert.equal(await onDrive('a.txt'), 'hello')
  me = { profileId: 'boss', role: 'admin' }
  assert.equal((await toOrbit((await drive('Locked')).id, { path: 'a.txt', move: true })).status, 403)
})

test('tidying removes only folders with nothing left in them', async () => {
  const { id } = await drive('Holiday')
  const dir = `${base}/drives/My Disk/photos`
  await mkdir(`${dir}/gone`)
  await writeFile(`${dir}/gone/.DS_Store`, '')
  await mkdir(`${dir}/kept`)
  await writeFile(`${dir}/kept/.hidden`, 'x')
  assert.equal((await call('POST', `/${id}/tidy`, { path: 'photos' })).status, 200)
  assert.deepEqual(await readdir(dir), ['kept'])
})

test('a drive file gets a preview, kept off the drive and only for people with access', async () => {
  Object.assign(config, { dir: `${base}/cache`, work: `${base}/work` })
  await writeFile(`${base}/drives/My Disk/logo.ai`, '%PDF-1.4')
  const drive = (await listDrives()).find((d) => d.name === 'Holiday')
  const before = await readdir(drive.root)
  const get = (p) => fetch(`${url}/${drive.id}/preview?path=${encodeURIComponent(p)}`)
  me = { profileId: 'boss', role: 'admin' }
  const { files } = await (await fetch(`${url}/${drive.id}/browse`)).json()
  assert.equal(files.find((f) => f.filename === 'logo.ai').preview, 'pdf')
  const res = await get('logo.ai')
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.equal(await res.text(), '%PDF-1.4')
  assert.equal((await get('a.txt')).status, 404)
  assert.equal((await get('link')).status, 404)
  assert.deepEqual(await readdir(drive.root), before)
  assigned = {}
  me = { profileId: 'eva', role: 'user' }
  assert.equal((await get('logo.ai')).status, 404)
})
