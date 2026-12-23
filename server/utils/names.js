export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const convertedName = (filename, ext) => filename.replace(/\.[^.]*$/, '') + ext
