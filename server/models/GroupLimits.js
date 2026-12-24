import mongoose from 'mongoose'

// What members may not do in their group's shared folder: { profileId: ['delete', …] }. Not listed means everything.
const groupLimitsSchema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId },
  members: { type: Object, default: {} },
}, { timestamps: true, minimize: false })

export default mongoose.model('OrbitGroupLimits', groupLimitsSchema)
