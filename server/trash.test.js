import test from 'node:test'
import assert from 'node:assert/strict'
import File from './models/File.js'
import Folder from './models/Folder.js'
import { trashFolder, purge, expiresAt, TRASH_DAYS } from './trash.js'

const query = (value) => ({ select: () => ({ lean: async () => value }) })

test('trashing a folder ends even when two folders are each other\'s parent', async (t) => {
  const children = { a: ['b'], b: ['a'] }
  let calls = 0
  t.mock.method(Folder, 'find', (filter) => {
    assert.ok(++calls < 10, 'walked the loop forever')
    return query(filter.parentId.$in.flatMap((id) => children[id] || []).map((_id) => ({ _id })))
  })
  t.mock.method(Folder, 'updateOne', async () => {})
  const folders = t.mock.method(Folder, 'updateMany', async () => {})
  t.mock.method(File, 'updateMany', async () => {})
  await trashFolder({ _id: 'a' }, 'me')
  assert.deepEqual(folders.mock.calls[0].arguments[0]._id.$in, ['b'])
})

test('a purge keeps the records of objects the storage would not delete', async (t) => {
  t.mock.method(File, 'find', () => query([{ _id: 1, objectKey: 'ok' }, { _id: 2, objectKey: 'stuck' }]))
  const files = t.mock.method(File, 'deleteMany', async () => {})
  const folders = t.mock.method(Folder, 'deleteMany', async () => {})
  const s3 = { send: async () => ({ Errors: [{ Key: 'stuck' }] }) }
  assert.equal(await purge(s3, 'bucket', { _id: 'root' }), 1)
  assert.deepEqual(files.mock.calls[0].arguments[0]._id.$in, [1])
  assert.equal(folders.mock.callCount(), 0)
})

test('an item expires after the retention window', () => {
  assert.equal(expiresAt('2026-01-01T00:00:00Z') - new Date('2026-01-01T00:00:00Z'), TRASH_DAYS * 86_400_000)
})
