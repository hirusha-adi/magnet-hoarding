import { promisify } from 'node:util'
import express from 'express'
import multer from 'multer'
import sharp from 'sharp'
import { requireAdmin, requireAgent } from './access.mjs'
import { transaction } from './database.mjs'
import { limitConcurrency } from './rate-limits.mjs'
import { readId, readText, RequestError } from './validation.mjs'

const pageSize = 24
const maxImages = 10
const thumbSize = 640
const readForm = promisify(multer({
  limits: {
    fileSize: 8 * 1024 * 1024, files: maxImages,
    fields: 6, fieldSize: 128 * 1024, fieldNestingDepth: 0,
  },
}).array('images', maxImages))

async function upload(req, res) {
  try {
    await readForm(req, res)
  } catch (error) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      throw new RequestError(413, 'Each image must be 8 MiB or smaller.')
    }
    throw new RequestError(400, 'Check the form fields and attach up to 10 images.')
  }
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

function readFields(body, { useDisplayName = false } = {}) {
  const description = readText(body?.description, 'Description', 10_000, true)
  const uri = readText(body?.uri, 'Magnet URL', 32_768)
  const params = /^magnet:\?/i.test(uri) && new URL(uri).searchParams
  if (!params || /[\r\n\t]/.test(uri) || !params.getAll('xt').some(value => value.trim())) {
    throw new RequestError(400, 'Enter a magnet URL with an xt parameter.')
  }
  const title = readText(useDisplayName && body.title === undefined ? params.get('dn') : body.title, 'Title', 250)
  return { title, description, uri }
}

function tagName(value) {
  if (typeof value !== 'string') throw new RequestError(400, 'Tags must be text.')
  return readText(value.normalize().replace(/\s+/g, ' '), 'Tag name', 64)
}

function readTags(value) {
  if (value === undefined) return
  let names
  try {
    names = typeof value === 'string' ? JSON.parse(value) : value
  } catch {
    throw new RequestError(400, 'Invalid tag list.')
  }
  if (!Array.isArray(names)) throw new RequestError(400, 'Invalid tag list.')
  const tags = new Map()
  for (const item of names) {
    const name = tagName(item)
    const folded = name.toLowerCase()
    if (!tags.has(folded)) tags.set(folded, name)
    if (tags.size > 32) throw new RequestError(400, 'A magnet can have up to 32 tags.')
  }
  return tags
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
    (SELECT json_group_array(name ORDER BY position) FROM magnet_tags WHERE magnetId = m.id) AS tags,
    (SELECT json_group_array(id ORDER BY position) FROM images WHERE magnetId = m.id) AS images,
    (SELECT count(*) FROM comments WHERE magnetId = m.id) AS commentCount
  FROM magnets m
`
const unpack = row => ({ ...row, tags: JSON.parse(row.tags), images: JSON.parse(row.images) })

export function installLibrary(api, db, limits, agent) {
  const getMagnet = db.prepare(selectMagnet + ' WHERE m.id = ?')
  function findMagnet(id) {
    const row = getMagnet.get(id)
    if (!row) throw new RequestError(404, 'Magnet not found.')
    return unpack(row)
  }

  const tagCounts = db.prepare(`
    SELECT name, count(*) AS count FROM magnet_tags
    GROUP BY folded, name ORDER BY count DESC, folded
  `)
  api.get('/tags', limits.reads, (req, res) => res.json({ tags: tagCounts.all() }))

  const canonicalTag = db.prepare('SELECT name FROM magnet_tags WHERE folded = ? LIMIT 1')
  const clearTags = db.prepare('DELETE FROM magnet_tags WHERE magnetId = ?')
  const addTag = db.prepare('INSERT INTO magnet_tags (magnetId, folded, name, position) VALUES (?, ?, ?, ?)')
  function replaceTags(magnetId, tags) {
    // Look up names before deleting so even a tag used only here retains its original casing.
    const rows = Array.from(tags, ([folded, name]) => [folded, canonicalTag.get(folded)?.name ?? name])
    clearTags.run(magnetId)
    rows.forEach(([folded, name], position) => addTag.run(magnetId, folded, name, position))
  }

  // instr treats SQL wildcards such as % and _ as literal search text.
  const filter = `
    WHERE ($tag = '' OR EXISTS (SELECT 1 FROM magnet_tags WHERE magnetId = m.id AND folded = $tag))
      AND ($q = '' OR instr(fold(title), $q) OR instr(fold(description), $q) OR instr(fold(uri), $q)
        OR EXISTS (SELECT 1 FROM magnet_tags WHERE magnetId = m.id AND instr(folded, $q)))
  `
  const count = db.prepare('SELECT count(*) AS total FROM magnets m ' + filter)
  const list = order => db.prepare(`${selectMagnet} ${filter} ORDER BY ${order} LIMIT ${pageSize} OFFSET $offset`)
  const lists = new Map([
    ['newest', list('m.id DESC')],
    ['oldest', list('m.id ASC')],
    ['title', list('fold(m.title), m.id')],
  ])

  api.get('/magnets', limits.reads, (req, res) => {
    const q = readText(req.query.q, 'Search', 32_768, true).toLowerCase()
    const tag = req.query.tag ? tagName(req.query.tag).toLowerCase() : ''
    const page = Number(req.query.page ?? 1)
    const query = lists.get(req.query.sort ?? 'newest')
    if (!query || !Number.isSafeInteger(page) || page < 1 || page > Number.MAX_SAFE_INTEGER / pageSize) {
      throw new RequestError(400, 'Invalid page or sort order.')
    }
    const params = { $q: q, $tag: tag }
    const { total } = count.get(params)
    const rows = query.all({ ...params, $offset: (page - 1) * pageSize })
    res.json({ magnets: rows.map(unpack), total })
  })

  api.get('/magnets/:id', limits.reads, (req, res) => {
    const magnet = findMagnet(readId(req.params.id))
    const comments = db.prepare(`
      SELECT id, author, role, body, createdAt FROM comments
      WHERE magnetId = ? ORDER BY id
    `).all(magnet.id)
    res.json({ magnet, comments })
  })

  const full = db.prepare('SELECT data FROM images WHERE id = ?')
  const preview = db.prepare('SELECT coalesce(thumbnail, data) AS data FROM images WHERE id = ?')
  api.get('/images/:id', limits.images, (req, res) => {
    const query = req.query.thumbnail === '1' ? preview : full
    const image = query.get(readId(req.params.id))
    if (!image) throw new RequestError(404, 'Image not found.')
    res.type('image/webp').end(image.data)
  })

  const insertMagnet = db.prepare(`
    INSERT INTO magnets (title, description, uri, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)
  `)
  const existing = db.prepare('SELECT id FROM magnets WHERE uri = ? ORDER BY id LIMIT 1')
  const touchAgent = db.prepare('UPDATE agent_tokens SET lastUsedAt = ? WHERE id = ?')
  agent.post('/magnets', requireAgent(db), limits.admin, express.json({ limit: '1mb' }), (req, res) => {
    if (!req.is('application/json')) throw new RequestError(415, 'Send application/json.')
    const body = req.body
    if (!body || Array.isArray(body) ||
        Object.keys(body).some(key => !['uri', 'title', 'description', 'tags'].includes(key))) {
      throw new RequestError(400, 'Send one object with uri, title, description and tags only.')
    }
    if (body.tags !== undefined && !Array.isArray(body.tags)) {
      throw new RequestError(400, 'Tags must be an array.')
    }
    const { title, description, uri } = readFields(body, { useDisplayName: true })
    const tags = readTags(body.tags)
    const now = new Date().toISOString()
    const result = transaction(db, () => {
      // Recheck revocation after reading the body. Serialize lookup and insert for safe retries.
      if (!touchAgent.run(now, req.agentId).changes) throw new RequestError(401, 'Agent token revoked.')
      const match = existing.get(uri)
      if (match) return { id: match.id, created: false }
      const id = insertMagnet.run(title, description, uri, now, now).lastInsertRowid
      if (tags) replaceTags(id, tags)
      return { id, created: true }
    })
    res.status(result.created ? 201 : 200).json(result)
  })

  async function saveMagnet(req, res) {
    await upload(req, res)
    const { title, description, uri } = readFields(req.body)
    const tags = readTags(req.body.tags)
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
        magnetId = insertMagnet.run(title, description, uri, now, now).lastInsertRowid
      }
      if (tags) replaceTags(magnetId, tags)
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
  const withUploadSlot = limitConcurrency(2)
  const save = [requireAdmin, limits.admin, express.json({ limit: '1mb' }), withUploadSlot(saveMagnet)]
  api.post('/magnets', save)
  api.put('/magnets/:id', save)
  api.delete('/magnets/:id', requireAdmin, limits.admin, (req, res) => {
    const result = db.prepare('DELETE FROM magnets WHERE id = ?').run(readId(req.params.id))
    if (!result.changes) throw new RequestError(404, 'Magnet not found.')
    res.status(204).end()
  })

  api.post('/magnets/:id/comments', limits.comments, express.json({ limit: '32kb' }), (req, res) => {
    const { id } = findMagnet(readId(req.params.id))
    const body = readText(req.body?.body, 'Comment', 3000)
    const { name: author, role } = req.user
    const createdAt = new Date().toISOString()
    const result = db.prepare(`
      INSERT INTO comments (magnetId, author, role, body, createdAt) VALUES (?, ?, ?, ?, ?)
    `).run(id, author, role, body, createdAt)
    res.status(201).json({ comment: { id: result.lastInsertRowid, author, role, body, createdAt } })
  })
  api.delete('/magnets/:id/comments/:commentId', requireAdmin, limits.admin, (req, res) => {
    const result = db.prepare('DELETE FROM comments WHERE magnetId = ? AND id = ?')
      .run(readId(req.params.id), readId(req.params.commentId))
    if (!result.changes) throw new RequestError(404, 'Comment not found.')
    res.status(204).end()
  })
}
