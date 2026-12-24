import fs from 'node:fs'
import path from 'node:path'
import crypto, { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import File from './models/File.js'
import { childOwnership } from './utils/scope.js'
import { mimeFor } from './utils/mime.js'
import { getUserSettings } from './settings.js'
import { planVideo } from './utils/transcode.js'
import { planImage } from './utils/image.js'
import { enqueue } from './transcodeQueue.js'

export const BUCKET = process.env.MINIO_BUCKET || 'orbit-uploads'
const MINIO_INTERNAL = `http://${process.env.MINIO_ENDPOINT || 'minio'}:${process.env.MINIO_PORT || '9000'}`

export const s3 = new S3Client({
  region: 'us-east-1',
  endpoint: MINIO_INTERNAL,
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY,
    secretAccessKey: process.env.MINIO_SECRET_KEY,
  },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
})

export const MAX_UPLOAD_BYTES = parseInt(process.env.ORBIT_MAX_UPLOAD_BYTES, 10) || 5 * 1024 * 1024 * 1024

export function md5Base64(filePath, onBytes) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', chunk => { hash.update(chunk); onBytes?.(chunk.length) })
    stream.on('end', () => resolve(hash.digest('base64')))
  })
}

function readCounted(filePath, onBytes) {
  const file = fs.createReadStream(filePath)
  if (!onBytes) return file
  const counter = new Transform({ transform(chunk, _enc, cb) { onBytes(chunk.length); cb(null, chunk) } })
  file.on('error', (err) => counter.destroy(err))
  counter.on('close', () => file.destroy())
  return file.pipe(counter)
}

// Puts a file from disk into Orbit, for uploads and for copies from a drive. The file on disk is left alone.
// It's read twice, so `onBytes` adds up to twice the size.
export async function storeFile({ filePath, name, mimeType, size, parent, pid, onBytes }) {
  const own = childOwnership(parent, pid)
  const keyPrefix = own.groupId ? `uploads/group/${own.groupId}` : `uploads/${pid}`
  const objectKey = `${keyPrefix}/${randomUUID()}${path.extname(name)}`
  const contentType = mimeFor(name, mimeType)

  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: objectKey,
    ContentMD5: await md5Base64(filePath, onBytes),
    Body: readCounted(filePath, onBytes),
    ContentType: contentType,
    ContentLength: size,
  }))

  let doc
  try {
    doc = await File.create({ filename: name, objectKey, mimeType: contentType, size, folderId: parent?._id || null, ...own })
  } catch (err) {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: objectKey })).catch(() => {})
    throw err
  }

  if (contentType.startsWith('video/') || contentType.startsWith('image/')) {
    try {
      const settings = await getUserSettings(pid)
      const needs = contentType.startsWith('video/')
        ? settings.transcodeVideos && (await planVideo(filePath, name)) !== 'skip'
        : settings.convertImages && planImage(name, contentType) !== 'skip'
      if (needs) {
        doc.transcodeStatus = 'pending'
        await doc.save()
        enqueue(doc._id)
      }
    } catch (err) {
      console.error('[orbit] media convert enqueue check failed:', err.message)
    }
  }
  return doc
}
