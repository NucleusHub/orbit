// Deleted items stay in the database until the trash is emptied. Every find skips them unless the query
// asks about `trashedAt` itself or passes { withTrashed: true }.
export function trashable(schema) {
  schema.add({
    trashedAt: { type: Date, default: null },
    trashedBy: { type: String, default: null },
    // What was deleted along with a folder points at that folder; the item the user deleted has trashTop.
    trashRoot: { type: String, default: null, index: true },
    trashTop: { type: Boolean, default: false },
  })
  schema.index({ trashedBy: 1, trashTop: 1 })
  schema.pre(['find', 'findOne', 'countDocuments'], function () {
    if (this.getOptions().withTrashed || 'trashedAt' in this.getFilter()) return
    this.where({ trashedAt: null })
  })
}

export const NOT_TRASHED = { trashedAt: null, trashedBy: null, trashRoot: null, trashTop: false }
