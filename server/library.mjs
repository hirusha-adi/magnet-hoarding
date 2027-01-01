import multer from 'multer'
import sharp from 'sharp'
import { requireAdmin } from './access.mjs'
import { transaction } from './database.mjs'
import { readId, readText, RequestError } from './validation.mjs'

const pageSize = 24
const maxImages = 10
const thumbSize = 640
const readForm = multer({
  limits: {
    fileSize: 8 * 1024 * 1024, files: maxImages,
    fields: 5, fieldSize: 128 * 1024, fieldNestingDepth: 0,
  },
}).array('images', maxImages)

function upload(req, res, next) {
  readForm(req, res, error => {
    if (!error) return next()
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(new RequestError(413, 'Each image must be 8 MiB or smaller.'))
    }
    next(new RequestError(400, 'Check the form fields and attach up to 10 images.'))
  })
}

function rasterHeader(bytes) {
  const header = bytes.toString('latin1', 0, 12)
  return header.startsWith('\xff\xd8\xff') || header.startsWith('\x89PNG\r\n\x1a\n') ||
    header.startsWith('GIF87a') || header.startsWith('GIF89a') ||
    (header.startsWith('RIFF') && header.endsWith('WEBP'))
}

async function encodeImage(file) {
  try {
    // Keep other formats out of the decoder, then confirm actual type and size.
    if (!rasterHeader(file.buffer)) throw new Error()
    const image = sharp(file.buffer, { limitInputPixels: 40_000_000 })
    const metadata = await image.metadata()
    if (!['jpeg', 'png', 'webp', 'gif'].includes(metadata.format)) throw new Error()
    const { data, info } = await image.rotate()
      .resize(4096, 4096, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer({ resolveWithObject: true })
    // Small originals double as their own preview.
    const thumbnail = Math.max(info.width, info.height) <= thumbSize ? null :
      await sharp(data).resize(thumbSize, thumbSize, { fit: 'inside' }).webp().toBuffer()
    return { data, thumbnail }
  } catch {
    throw new RequestError(400, 'Use a valid JPEG, PNG, WebP or GIF image of up to 40 megapixels.')
  }
}

function readFields(body) {
  const title = readText(body?.title, 'Title', 250)
  const description = readText(body?.description, 'Description', 10_000, true)
  const uri = readText(body?.uri, 'Magnet URL', 32_768)
  if (!/^magnet:\?/i.test(uri) || /[\r\n\t]/.test(uri) ||
      !new URL(uri).searchParams.getAll('xt').some(value => value.trim())) {
    throw new RequestError(400, 'Enter a magnet URL with an xt parameter.')
  }
  return { title, description, uri }
}

// Existing image IDs stay in place. A null slot consumes the next uploaded file.
function readImageOrder(value, existing, fileCount) {
  if (value === undefined) return [...existing, ...Array(fileCount).fill(null)]
  try {
    const order = JSON.parse(value)
    if (Array.isArray(order) && order.length <= maxImages) {
      const ids = order.filter(id => id !== null)
      if (order.length - ids.length === fileCount && new Set(ids).size === ids.length &&
          ids.every(id => existing.includes(id))) return order
    }
  } catch {
    // Malformed JSON and unknown image IDs are both invalid updates.
  }
  throw new RequestError(400, 'Invalid image selection. Reload the magnet and try again.')
}

const selectMagnet = `
  SELECT m.*,
    (SELECT json_group_array(id ORDER BY position) FROM images WHERE magnetId = m.id) AS images,
    (SELECT count(*) FROM comments WHERE magnetId = m.id) AS commentCount
  FROM magnets m
`
const unpack = row => ({ ...row, images: JSON.parse(row.images) })

export function installLibrary(api, db) {
  const getMagnet = db.prepare(selectMagnet + ' WHERE m.id = ?')
  function findMagnet(id) {
    const row = getMagnet.get(id)
    if (!row) throw new RequestError(404, 'Magnet not found.')
    return unpack(row)
  }

  // instr treats SQL wildcards such as % and _ as literal search text.
  const filter = `WHERE $q = '' OR instr(fold(title), $q)
    OR instr(fold(description), $q) OR instr(fold(uri), $q)`
  const count = db.prepare('SELECT count(*) AS total FROM magnets ' + filter)
  const list = order => db.prepare(`${selectMagnet} ${filter} ORDER BY ${order} LIMIT ${pageSize} OFFSET $offset`)
  const lists = new Map([
    ['newest', list('m.id DESC')],
    ['oldest', list('m.id ASC')],
    ['title', list('fold(m.title), m.id')],
  ])

  api.get('/magnets', (req, res) => {
    const q = readText(req.query.q, 'Search', 32_768, true).toLowerCase()
    const page = Number(req.query.page ?? 1)
    const query = lists.get(req.query.sort ?? 'newest')
    if (!query || !Number.isSafeInteger(page) || page < 1 || page > Number.MAX_SAFE_INTEGER / pageSize) {
      throw new RequestError(400, 'Invalid page or sort order.')
    }
    const { total } = count.get({ $q: q })
    const rows = query.all({ $q: q, $offset: (page - 1) * pageSize })
    res.json({ magnets: rows.map(unpack), total })
  })

  api.get('/magnets/:id', (req, res) => {
    const magnet = findMagnet(readId(req.params.id))
    const comments = db.prepare(`
      SELECT id, author, role, body, createdAt FROM comments
      WHERE magnetId = ? ORDER BY id
    `).all(magnet.id)
    res.json({ magnet, comments })
  })

  const full = db.prepare('SELECT data FROM images WHERE id = ?')
  const preview = db.prepare('SELECT coalesce(thumbnail, data) AS data FROM images WHERE id = ?')
  api.get('/images/:id', (req, res) => {
    const query = req.query.thumbnail === '1' ? preview : full
    const image = query.get(readId(req.params.id))
    if (!image) throw new RequestError(404, 'Image not found.')
    res.type('image/webp').end(image.data)
  })

  async function saveMagnet(req, res) {
    const { title, description, uri } = readFields(req.body)
    const previous = req.method === 'PUT' ? findMagnet(readId(req.params.id)) : null
    if (previous && req.body.updatedAt && req.body.updatedAt !== previous.updatedAt) {
      throw new RequestError(409, 'This magnet has changed. Reload before saving your edits.')
    }
    const files = req.files ?? []
    const order = readImageOrder(req.body.imageOrder, previous?.images ?? [], files.length)
    if (order.length > maxImages) {
      throw new RequestError(400, 'A magnet can have up to 10 images.')
    }

    // Decode sequentially before changing any rows, so a bad image fails the whole edit.
    const images = []
    for (const file of files) images.push(await encodeImage(file))
    const now = new Date().toISOString()
    const id = transaction(db, () => {
      let magnetId
      if (previous) {
        magnetId = previous.id
        const changed = db.prepare(`
          UPDATE magnets SET title = ?, description = ?, uri = ?, updatedAt = ?
          WHERE id = ? AND updatedAt = ?
        `).run(title, description, uri, now, magnetId, previous.updatedAt)
        if (!changed.changes) throw new RequestError(409, 'Magnet changed. Reload and try again.')
        for (const [index, imageId] of previous.images.entries()) {
          const position = order.indexOf(imageId)
          if (position === -1) db.prepare('DELETE FROM images WHERE id = ?').run(imageId)
          else if (position !== index) {
            db.prepare('UPDATE images SET position = ? WHERE id = ?').run(position, imageId)
          }
        }
      } else {
        magnetId = db.prepare(`
          INSERT INTO magnets (title, description, uri, createdAt, updatedAt)
          VALUES (?, ?, ?, ?, ?)
        `).run(title, description, uri, now, now).lastInsertRowid
      }
      const insert = db.prepare('INSERT INTO images (magnetId, position, thumbnail, data) VALUES (?, ?, ?, ?)')
      let nextFile = 0
      order.forEach((imageId, position) => {
        if (imageId !== null) return
        const { thumbnail, data } = images[nextFile++]
        insert.run(magnetId, position, thumbnail, data)
      })
      return magnetId
    })
    res.status(previous ? 200 : 201).json({ magnet: findMagnet(id) })
  }
  api.post('/magnets', requireAdmin, upload, saveMagnet)
  api.put('/magnets/:id', requireAdmin, upload, saveMagnet)
  api.delete('/magnets/:id', requireAdmin, (req, res) => {
    const result = db.prepare('DELETE FROM magnets WHERE id = ?').run(readId(req.params.id))
    if (!result.changes) throw new RequestError(404, 'Magnet not found.')
    res.status(204).end()
  })

  api.post('/magnets/:id/comments', (req, res) => {
    const { id } = findMagnet(readId(req.params.id))
    const body = readText(req.body?.body, 'Comment', 3000)
    const { name: author, role } = req.user
    const createdAt = new Date().toISOString()
    const result = db.prepare(`
      INSERT INTO comments (magnetId, author, role, body, createdAt) VALUES (?, ?, ?, ?, ?)
    `).run(id, author, role, body, createdAt)
    res.status(201).json({ comment: { id: result.lastInsertRowid, author, role, body, createdAt } })
  })
  api.delete('/magnets/:id/comments/:commentId', requireAdmin, (req, res) => {
    const result = db.prepare('DELETE FROM comments WHERE magnetId = ? AND id = ?')
      .run(readId(req.params.id), readId(req.params.commentId))
    if (!result.changes) throw new RequestError(404, 'Comment not found.')
    res.status(204).end()
  })
}
