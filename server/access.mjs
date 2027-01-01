import { createHash, randomBytes, scrypt, scryptSync } from 'node:crypto'
import { promisify } from 'node:util'
import express from 'express'
import { transaction } from './database.mjs'
import { limitConcurrency } from './rate-limits.mjs'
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

export function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') throw new RequestError(403, 'Administrator access required.')
  next()
}

export function requireAgent(db) {
  const find = db.prepare('SELECT id FROM agent_tokens WHERE digest = ?')
  return (req, res, next) => {
    const token = req.get('Authorization')?.match(/^Bearer (mag_[A-Za-z0-9_-]{43})$/i)?.[1]
    const agent = token && find.get(tokenDigest(token))
    if (!agent) {
      res.set('WWW-Authenticate', 'Bearer')
      throw new RequestError(401, 'Provide a valid agent token.')
    }
    req.agentId = agent.id
    req.keyId = 'agent:' + agent.id
    next()
  }
}

export function installAccess(api, db, adminKey, secureCookies, limits) {
  const json = express.json({ limit: '1mb' })
  const withKeySlot = limitConcurrency(4)
  const salt = db.prepare('SELECT salt FROM settings').get().salt
  configureAdministrator(db, adminKey, salt)

  const cookieName = secureCookies ? '__Host-magnet_session' : 'magnet_session'
  const cookiePattern = new RegExp(`(?:^|; *)${cookieName}=([a-zA-Z0-9_-]{43})(?:;|$)`)
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies }
  const sessionUser = db.prepare(`
    SELECT k.id, k.role, k.name FROM sessions s JOIN access_keys k ON k.id = s.keyId
    WHERE s.digest = ? AND s.expiresAt > ?
  `)
  const forgetToken = db.prepare('DELETE FROM sessions WHERE digest = ?')
  const findKey = db.prepare('SELECT id, role, name FROM access_keys WHERE digest = ?')

  api.use((req, res, next) => {
    const token = req.headers.cookie?.match(cookiePattern)?.[1]
    if (token) {
      req.tokenHash = tokenDigest(token)
      const key = sessionUser.get(req.tokenHash, Date.now())
      if (key) {
        req.keyId = key.id
        req.user = { role: key.role, name: key.name }
      }
    }
    next()
  })

  api.get('/session', (req, res) => res.json({ user: req.user ?? null }))
  api.post('/login', limits.login, json, withKeySlot(async (req, res) => {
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
  }))
  api.post('/logout', (req, res) => {
    if (req.tokenHash) forgetToken.run(req.tokenHash)
    res.clearCookie(cookieName, cookieOptions).status(204).end()
  })

  api.use((req, res, next) => {
    if (!req.user) throw new RequestError(401, 'Sign in with an access key.')
    next()
  })

  api.get('/keys', requireAdmin, limits.reads, (req, res) => {
    const keys = db.prepare(`
      SELECT id, name, createdAt, lastUsedAt FROM access_keys
      WHERE role = 'member' ORDER BY id DESC
    `).all()
    res.json({ keys })
  })
  api.post('/keys', requireAdmin, limits.keys, json, withKeySlot(async (req, res) => {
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
  }))
  api.delete('/keys/:id', requireAdmin, limits.admin, (req, res) => {
    const result = db.prepare("DELETE FROM access_keys WHERE id = ? AND role = 'member'").run(readId(req.params.id))
    if (!result.changes) throw new RequestError(404, 'Key not found.')
    res.status(204).end()
  })

  api.get('/agent-tokens', requireAdmin, limits.reads, (req, res) => {
    const tokens = db.prepare(`
      SELECT id, name, createdAt, lastUsedAt FROM agent_tokens ORDER BY id DESC
    `).all()
    res.json({ tokens })
  })
  api.post('/agent-tokens', requireAdmin, limits.keys, json, (req, res) => {
    const name = readText(req.body?.name, 'Token name', 80)
    const token = 'mag_' + randomBytes(32).toString('base64url')
    const createdAt = new Date().toISOString()
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO agent_tokens (adminId, name, digest, createdAt) VALUES (?, ?, ?, ?)
    `).run(req.keyId, name, tokenDigest(token), createdAt)
    res.status(201).json({ token, agent: { id, name, createdAt, lastUsedAt: null } })
  })
  api.delete('/agent-tokens/:id', requireAdmin, limits.admin, (req, res) => {
    const result = db.prepare('DELETE FROM agent_tokens WHERE id = ?').run(readId(req.params.id))
    if (!result.changes) throw new RequestError(404, 'Token not found.')
    res.status(204).end()
  })
}
