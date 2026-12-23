// Types a browser can show without running anything in them.
const INERT = /^(image\/(?!svg)|video\/|audio\/|application\/pdf$|text\/plain$)/i

// An uploaded HTML or SVG page must not run on the Nucleus origin with the viewer's session.
export function contentHeaders(res, mimeType) {
  res.set('X-Content-Type-Options', 'nosniff')
  if (!INERT.test(mimeType || '')) res.set('Content-Security-Policy', 'sandbox')
}

// A conversion swaps the object key, so the key identifies the bytes.
export const objectEtag = (objectKey) => `"${Buffer.from(objectKey).toString('base64url')}"`

export const etagMatches = (header, etag) =>
  !!header && header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
