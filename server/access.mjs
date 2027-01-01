import { createHash, randomBytes, scrypt, scryptSync } from 'node:crypto'
import { promisify } from 'node:util'
import { transaction } from './database.mjs'
import { readId, readText, RequestError } from './validation.mjs'

const derive = promisify(scrypt)
const sessionLifetime = 30 * 24 * 60 * 60 * 1000
const tokenDigest = token => createHash('sha256').update(token).digest('hex')

// One random salt per installation allows an indexed lookup with a single
// scrypt operation. Whitespace and case are significant in all access keys.
function configureAdministrator(db, adminKey, salt) {
  const digest = scryptSync(adminKey, salt, 32)
  transaction(db, () => {
    const match = db.prepare('SELECT role FROM access_keys WHERE digest = ?').get(digest)
    if (match?.role === 'member') {
      throw new Error('ADMIN_KEY matches a member key. Choose a different administrator key.')
    }
    if (match) return

    db.exec('DELETE FROM access_keys WHERE id = 1') // also expires previous admin sessions
    db.prepare(`
      INSERT INTO access_keys (id, name, role, digest, createdAt)
      VALUES (1, 'Admin', 'admin', ?, ?)
    `).run(digest, new Date().toISOString())
  })
}

function readKey(value) {
  if (typeof value !== 'string' || !value.length) {
    throw new RequestError(400, 'Enter an access key.')
  }
  return value
}

function loginLimiter() {
  const attempts = new Map()
  return (req, res, next) => {
    const now = Date.now()
    // Entries have a fixed lifetime and are inserted in expiration order.
    for (const [ip, record] of attempts) {
      if (record.expires > now) break
      attempts.delete(ip)
    }
    const record = attempts.get(req.ip) ?? { count: 0, expires: now + 60_000 }
    if (record.count >= 12 || attempts.size >= 10_000) {
      res.set('Retry-After', String(Math.ceil((record.expires - now) / 1000)))
      throw new RequestError(429, 'Too many attempts. Try again in a minute.')
    }
    attempts.set(req.ip, record)
    record.count++
    res.on('finish', () => {
      if (res.statusCode === 200) record.count--
    })
    next()
  }
}

export function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') throw new RequestError(403, 'Administrator access required.')
  next()
}

export function installAccess(api, db, adminKey, secureCookies) {
  const salt = db.prepare('SELECT salt FROM settings').get().salt
  configureAdministrator(db, adminKey, salt)

  const cookieName = secureCookies ? '__Host-magnet_session' : 'magnet_session'
  const cookiePattern = new RegExp(`(?:^|; *)${cookieName}=([a-zA-Z0-9_-]{43})(?:;|$)`)
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies }
  const sessionUser = db.prepare(`
    SELECT k.role, k.name FROM sessions s JOIN access_keys k ON k.id = s.keyId
    WHERE s.digest = ? AND s.expiresAt > ?
  `)
  const forgetToken = db.prepare('DELETE FROM sessions WHERE digest = ?')
  const findKey = db.prepare('SELECT id, role, name FROM access_keys WHERE digest = ?')

  api.use((req, res, next) => {
    const token = req.headers.cookie?.match(cookiePattern)?.[1]
    if (token) {
      req.tokenHash = tokenDigest(token)
      req.user = sessionUser.get(req.tokenHash, Date.now())
    }
    next()
  })

  api.get('/session', (req, res) => res.json({ user: req.user ?? null }))
  api.post('/login', loginLimiter(), async (req, res) => {
    const key = findKey.get(await derive(readKey(req.body?.key), salt, 32))
    if (!key) throw new RequestError(401, 'Invalid access key.')

    const token = randomBytes(32).toString('base64url')
    const now = Date.now()
    transaction(db, () => {
      if (req.tokenHash) forgetToken.run(req.tokenHash)
      db.prepare('DELETE FROM sessions WHERE expiresAt <= ?').run(now)
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenDigest(token), key.id, now + sessionLifetime)
      db.prepare('UPDATE access_keys SET lastUsedAt = ? WHERE id = ?').run(new Date(now).toISOString(), key.id)
    })
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionLifetime })
    res.json({ user: { name: key.name, role: key.role } })
  })
  api.post('/logout', (req, res) => {
    if (req.tokenHash) forgetToken.run(req.tokenHash)
    res.clearCookie(cookieName, cookieOptions).status(204).end()
  })

  api.use((req, res, next) => {
    if (!req.user) throw new RequestError(401, 'Sign in with an access key.')
    next()
  })

  api.get('/keys', requireAdmin, (req, res) => {
    const keys = db.prepare(`
      SELECT id, name, createdAt, lastUsedAt FROM access_keys
      WHERE role = 'member' ORDER BY id DESC
    `).all()
    res.json({ keys })
  })
  api.post('/keys', requireAdmin, async (req, res) => {
    const name = readText(req.body?.name, 'Name', 80, true)
    const digest = await derive(readKey(req.body?.key), salt, 32)
    const createdAt = new Date().toISOString()
    const key = transaction(db, () => {
      if (findKey.get(digest)) throw new RequestError(409, 'That key is already in use.')
      const { lastInsertRowid: id } = db.prepare(`
        INSERT INTO access_keys (name, role, digest, createdAt) VALUES (?, 'member', ?, ?)
      `).run(name, digest, createdAt)
      const label = name || `Member ${id - 1}`
      if (!name) db.prepare('UPDATE access_keys SET name = ? WHERE id = ?').run(label, id)
      return { id, name: label, createdAt, lastUsedAt: null }
    })
    res.status(201).json({ key })
  })
  api.delete('/keys/:id', requireAdmin, (req, res) => {
    const result = db.prepare("DELETE FROM access_keys WHERE id = ? AND role = 'member'").run(readId(req.params.id))
    if (!result.changes) throw new RequestError(404, 'Key not found.')
    res.status(204).end()
  })
}
