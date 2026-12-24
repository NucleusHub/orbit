import test from 'node:test'
import assert from 'node:assert/strict'
import GroupLimits from '../models/GroupLimits.js'
import Drive from '../models/Drive.js'
import { groupAccess, may, mayPlace, rightsOn } from './scope.js'
import { cleanMembers } from './rights.js'

const groups = [{ _id: 'g1' }, { _id: 'g2' }]
const mine = (groupId) => ({ groupId, ownerId: 'eva', profileId: 'eva' })

test('group limits take rights away only where they are set, and never from an admin', async (t) => {
  t.mock.method(GroupLimits, 'find', () => ({ lean: async () => [{ _id: 'g1', members: { eva: ['delete', 'add'], jan: ['change'] } }] }))
  const eva = await groupAccess(groups, { profileId: 'eva', role: 'user' })
  assert.deepEqual(rightsOn(mine('g1'), 'eva', eva), { canEdit: true, canChange: true, canDelete: false })
  assert.deepEqual(rightsOn(mine('g2'), 'eva', eva), { canEdit: true, canChange: true, canDelete: true })
  assert.deepEqual(rightsOn(mine(null), 'eva', eva), { canEdit: true, canChange: true, canDelete: true })
  assert.equal(rightsOn({ groupId: 'g2', ownerId: 'jan' }, 'eva', eva).canEdit, false)
  assert.equal(may('add', { groupId: 'g1' }, eva), false)
  assert.equal(may('add', null, eva), true)
  // Around inside g1 is fine; out of it is a delete, into it an add.
  assert.equal(mayPlace(mine('g1'), { groupId: 'g1' }, eva), true)
  assert.equal(mayPlace(mine('g1'), null, eva), false)
  assert.equal(mayPlace(mine(null), { groupId: 'g1' }, eva), false)
  assert.equal(mayPlace(mine('g2'), null, eva), true)
  const admin = await groupAccess(groups, { profileId: 'eva', role: 'admin' })
  assert.equal(may('add', { groupId: 'g1' }, admin), true)
})

test('only known people and rights are saved, and an emptied list is really written', () => {
  assert.deepEqual(cleanMembers({ eva: ['delete', 'x'], stranger: [] }, ['eva', 'jan']), { eva: ['delete'] })
  assert.deepEqual(cleanMembers(null, ['eva']), {})
  for (const Model of [Drive, GroupLimits]) {
    const query = Model.updateOne({}, { $set: { members: {} } })
    assert.deepEqual(query._castUpdate(query.getUpdate()).$set.members, {})
  }
})
