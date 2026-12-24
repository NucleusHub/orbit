import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import mongoose from 'mongoose'
import filesRouter from './routes/files.js'
import foldersRouter from './routes/folders.js'
import groupsRouter from './routes/groups.js'
import profilesRouter from './routes/profiles.js'
import settingsRouter from './routes/settings.js'
import publicRouter from './routes/public.js'
import trashRouter from './routes/trash.js'
import drivesRouter from './routes/drives.js'
import { requireAuth } from './middleware/auth.js'
import { requireAppEnabled } from './core/server/appAccess.js'
import { loadJwtSecret } from './core/server/auth.js'
import { resumePending } from './transcodeQueue.js'
import { s3, BUCKET } from './routes/files.js'
import { startPurging } from './trash.js'
import { startPreviews } from './previews.js'
import { setTokenSecret } from './utils/fileTokens.js'

const app = express()
const PORT = process.env.PORT || 3003

app.use(cors({ origin: true, credentials: true }))
app.use(express.json())
app.use(cookieParser())

app.get('/api/orbit/health', (req, res) => res.json({ status: 'ok' }))
app.use('/api/orbit/public', publicRouter)
app.use('/api/orbit', requireAppEnabled('orbit'))
app.use('/api/orbit/files', filesRouter)
app.use('/api/orbit/folders', foldersRouter)
app.use('/api/orbit/groups', groupsRouter)
app.use('/api/orbit/profiles', profilesRouter)
app.use('/api/orbit/settings', settingsRouter)
app.use('/api/orbit/trash', trashRouter)
app.use('/api/orbit/drives', requireAuth, drivesRouter)

mongoose
  .connect(process.env.MONGODB_URI)
  .then(async () => {
    console.log('Connected to MongoDB')
    setTokenSecret(await loadJwtSecret(mongoose.connection.db))
    app.listen(PORT, () => console.log(`Orbit server on port ${PORT}`))
    resumePending()
    startPurging(s3, BUCKET)
    startPreviews()
  })
  .catch(err => {
    console.error('MongoDB connection error:', err)
    process.exit(1)
  })
