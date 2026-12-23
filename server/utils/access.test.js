import test from 'node:test'
import assert from 'node:assert/strict'
import { serializeFile } from './serialize.js'
import { contentHeaders, objectEtag, etagMatches } from './contentHeaders.js'
import { escapeRegex, convertedName } from './names.js'
import { hashPassword, matchingHashes, verifyHeaderPassword } from './password.js'
import { folderLock, folderLocks, lockingFolder } from './locks.js'
import { setTokenSecret, signFileToken, signShareToken, isUnlocked, isShared, signFolderKey, readFolderKey, isOpened } from './fileTokens.js'
import { isProof, keyTo } from './unlock.js'
import Folder from '../models/Folder.js'

setTokenSecret('only for tests')

const req = { profile: { profileId: 'me' }, gset: new Set() }
const file = { _id: 'f1', profileId: 'me', objectKey: 'uploads/me/x.txt', passwordHash: null }

const headersFor = (type) => {
  const out = {}
  contentHeaders({ set: (k, v) => { out[k] = v } }, type)
  return out
}

test('a protected or locked file leaks neither a url nor its object key', () => {
  for (const out of [serializeFile({ ...file, passwordHash: 'a:b' }, req), serializeFile(file, req, null, 'closed')]) {
    assert.equal(out.protected, true)
    assert.equal(out.url, undefined)
    assert.equal(out.objectKey, undefined)
    assert.equal(out.passwordHash, undefined)
  }
})

test('an open folder lock puts a token in the url', () => {
  assert.equal(serializeFile(file, req, null, 'open', () => 'T').url, '/api/orbit/files/f1/raw?t=T')
  assert.equal(serializeFile(file, req).url, '/api/orbit/files/f1/raw')
})

test('pages and scripts are sandboxed, media is not', () => {
  for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'IMAGE/SVG+XML', '', undefined]) {
    assert.equal(headersFor(type)['Content-Security-Policy'], 'sandbox', String(type))
  }
  for (const type of ['image/png', 'video/mp4', 'audio/mpeg', 'application/pdf', 'text/plain']) {
    assert.equal(headersFor(type)['Content-Security-Policy'], undefined, type)
    assert.equal(headersFor(type)['X-Content-Type-Options'], 'nosniff')
  }
})

test('the etag follows the object and matches revalidation headers', () => {
  const etag = objectEtag('uploads/me/a.heic')
  assert.notEqual(etag, objectEtag('uploads/me/b.jpg'))
  assert.ok(etagMatches(`"old", W/${etag}`, etag))
  assert.ok(!etagMatches(undefined, etag))
  assert.ok(!etagMatches('"old"', etag))
})

test('search text is matched literally', () => {
  const re = new RegExp(escapeRegex('a(1)+.txt'))
  assert.ok(re.test('a(1)+.txt'))
  assert.ok(!re.test('a11xtxt'))
  assert.doesNotThrow(() => new RegExp(escapeRegex('([')))
})

test('a converted file keeps its current name with the new extension', () => {
  assert.equal(convertedName('holiday.final.heic', '.jpg'), 'holiday.final.jpg')
  assert.equal(convertedName('clip', '.mp4'), 'clip.mp4')
})

test('a folder password header works as utf-8 bytes or as latin1', () => {
  const asHeader = (s) => Buffer.from(s, 'utf8').toString('latin1')
  assert.ok(verifyHeaderPassword(asHeader('žluťoučký'), hashPassword('žluťoučký')))
  assert.ok(verifyHeaderPassword(asHeader('café'), hashPassword('café')))
  assert.ok(verifyHeaderPassword('café', hashPassword('café')))
  assert.ok(verifyHeaderPassword('abc', hashPassword('abc')))
  assert.ok(!verifyHeaderPassword('abd', hashPassword('abc')))
  assert.ok(!verifyHeaderPassword(undefined, hashPassword('abc')))
})

test('folder locks are inherited and survive a parent loop', async () => {
  const folders = [
    { _id: '1', passwordHash: 'h' }, { _id: '2', parentId: '1' }, { _id: '3' },
    { _id: '4', parentId: '5' }, { _id: '5', parentId: '4' },
  ]
  assert.deepEqual([...folderLocks(folders)].sort(), [['1', 'h'], ['2', 'h']])
  const byId = new Map(folders.map((f) => [f._id, f]))
  assert.equal(await folderLock(folders[1], async (id) => byId.get(id)), 'h')
  assert.equal(await folderLock(folders[3], async (id) => byId.get(id)), null)
  assert.equal((await lockingFolder(folders[1], async (id) => byId.get(id)))._id, '1')
})

const withKey = (key, profileId = 'me') => ({ profile: { profileId }, opened: readFolderKey(key, profileId) })

test('a folder key opens only its own locks, for its own profile', () => {
  const [work, home] = [hashPassword('orbit'), hashPassword('orbit')]
  const key = signFolderKey('me', [], [work])
  assert.ok(isOpened(withKey(key), work))
  assert.ok(!isOpened(withKey(key), home), 'a new or another lock, even with the same password')
  assert.ok(!isOpened(withKey(key, 'someone else'), work))
  const both = signFolderKey('me', withKey(key).opened, [home])
  assert.ok(isOpened(withKey(both), work) && isOpened(withKey(both), home), 'the next password adds to it')
})

test('nothing else passes as a folder key, nor a key as something else', () => {
  const key = signFolderKey('me', [], [hashPassword('orbit')])
  const forged = key.replace(/[^.]+$/, 'x'.repeat(43))
  for (const bad of [undefined, '', 'me', forged, signFileToken('me'), signShareToken('me')]) {
    assert.equal(readFolderKey(bad, 'me').size, 0, String(bad))
  }
  assert.ok(!isUnlocked(key, 'me') && !isShared(key, 'me'))
})

test('a key stays small enough for a header', () => {
  const many = Array.from({ length: 300 }, (_, i) => `salt${i}:hash`)
  const key = signFolderKey('6730a1b2c3d4e5f6a7b8c9d0', [], many)
  assert.ok(key.length < 4000, String(key.length))
  assert.ok(isOpened(withKey(key, '6730a1b2c3d4e5f6a7b8c9d0'), many.at(-1)), 'the newest is kept')
})

test('unlocking a folder opens those inside with the same password, not the others', async (t) => {
  const below = { work: ['same', 'plain'], plain: ['deep', 'other'] }
  const hashes = { same: hashPassword('orbit'), deep: hashPassword('orbit'), other: hashPassword('different') }
  t.mock.method(Folder, 'find', ({ parentId, _id }) => ({ select: () => ({ lean: async () => parentId
    ? parentId.$in.flatMap((id) => below[id] || []).map((id) => ({ _id: id }))
    : _id.$in.filter((id) => hashes[id]).map((id) => ({ passwordHash: hashes[id] })) }) }))
  const work = { _id: 'work', passwordHash: hashPassword('orbit') }
  const req = { ...withKey(undefined), body: { password: 'orbit' } }
  assert.ok(isProof(req.body, work.passwordHash))
  const opened = withKey(await keyTo(work, req))
  assert.ok([work.passwordHash, hashes.same, hashes.deep].every((h) => isOpened(opened, h)))
  assert.ok(!isOpened(opened, hashes.other))
  const otherProof = withKey(await keyTo(work, { ...req, body: {} }))
  assert.ok(isOpened(otherProof, work.passwordHash) && !isOpened(otherProof, hashes.same), 'without a password only the folder itself')
})

test('only the right password proves anything', async () => {
  const hash = hashPassword('žluťoučký')
  assert.ok(isProof({ password: 'žluťoučký' }, hash))
  for (const bad of [undefined, {}, { password: '' }, { password: 'x' }, { password: 5 }, { password: { $ne: null } }]) assert.ok(!isProof(bad, hash))
  assert.deepEqual(await matchingHashes('žluťoučký', [hash, hashPassword('x')]), [hash])
})
