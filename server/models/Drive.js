import mongoose from 'mongoose'

// Who an external drive is assigned to, each with what they may not do on it: { profileId: ['delete', …] }.
// Kept while it's unplugged, so access returns with the drive.
const driveSchema = new mongoose.Schema({
  _id: { type: String },
  name: { type: String },
  members: { type: Object, default: {} },
}, { timestamps: true, minimize: false })

export default mongoose.model('OrbitDrive', driveSchema)
