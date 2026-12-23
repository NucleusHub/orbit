import path from 'path'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import sharp from 'sharp'

const run = promisify(execFile)

const NEEDS_CONVERT_EXT = new Set(['.heic', '.heif', '.tif', '.tiff'])
const NEEDS_CONVERT_MIME = new Set(['image/heic', 'image/heif', 'image/tiff'])

export function planImage(filename, mime) {
  const ext = path.extname(filename || '').toLowerCase()
  if (NEEDS_CONVERT_EXT.has(ext) || NEEDS_CONVERT_MIME.has(mime)) return 'convert'
  return 'skip'
}

export async function convertToJpeg(inPath, outPath) {
  try {
    await sharp(inPath, { failOn: 'none' })
      // Bake in EXIF orientation before the tag is dropped.
      .rotate()
      // The date and place a photo was taken.
      .keepExif()
      .jpeg({ quality: 82 })
      .toFile(outPath)
  } catch (err) {
    // sharp's prebuilt binaries can't decode HEIC. heif-convert can; it also keeps EXIF and bakes the orientation.
    const dir = await mkdtemp(`${outPath}-`)
    try {
      await run('heif-convert', ['--quiet', '-q', '82', inPath, path.join(dir, 'out.jpg')], { timeout: 60_000 })
      // A file with several pictures (a spatial photo) comes out numbered: out-1.jpg, out-2.jpg.
      const [first] = (await readdir(dir)).sort()
      await rename(path.join(dir, first), outPath)
    } catch {
      throw err
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
