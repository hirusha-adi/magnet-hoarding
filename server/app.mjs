import { fileURLToPath } from 'node:url'
import express from 'express'
import { installAccess } from './access.mjs'
import { openDatabase } from './database.mjs'
import { installLibrary } from './library.mjs'
import { createRateLimits } from './rate-limits.mjs'
import { RequestError } from './validation.mjs'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))

export function createApp({ databaseDir = './database', adminKey, origin, secureCookies, rateLimits, now }) {
  if (typeof adminKey !== 'string' || !adminKey.length) {
    throw new Error('Set ADMIN_KEY in .env before starting the server.')
  }
  const publicOrigin = origin ? new URL(origin).origin : undefined
  if (publicOrigin && !/^https?:/.test(publicOrigin)) {
    throw new Error('APP_ORIGIN must be an HTTP or HTTPS URL.')
  }
  const app = express()
  app.disable('x-powered-by')
  // Caddy is the single trusted hop when running behind the HTTPS proxy.
  if (publicOrigin?.startsWith('https:')) app.set('trust proxy', 1)
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    next()
  })

  const limits = createRateLimits(rateLimits, now)
  const db = openDatabase(databaseDir)
  app.locals.db = db
  app.get('/healthz', (req, res) => {
    db.prepare('SELECT id FROM settings').get()
    res.json({ ok: true })
  })
  app.use(limits.requests)
  const api = express.Router()
  api.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    const differentOrigin = publicOrigin && req.headers.origin && req.headers.origin !== publicOrigin
    if (!['GET', 'HEAD'].includes(req.method) && differentOrigin) {
      throw new RequestError(403, 'Request could not be verified.')
    }
    next()
  })
  // The agent route uses bearer authentication exclusively, before any cookie handling.
  const agent = express.Router()
  api.use('/agent', agent)
  api.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Requested-With') !== 'Magnet') {
      throw new RequestError(403, 'Request could not be verified.')
    }
    next()
  })
  try {
    installAccess(api, db, adminKey, secureCookies ?? publicOrigin?.startsWith('https:') ?? false, limits)
    installLibrary(api, db, limits, agent)
  } catch (error) {
    db.close()
    throw error
  }
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }))
  app.use('/api', api)
  app.use(express.static(dist))
  app.get('/{*path}', (req, res) => res.sendFile('index.html', { root: dist }))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof RequestError) return res.status(error.status).json({ error: error.message })
    if (error.status === 413) return res.status(413).json({ error: 'Request is too large.' })
    if (error.status === 404) return res.status(404).json({ error: 'Not found.' })
    if (error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ error: 'Invalid request.' })
    }
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Try again.' })
  })
  return app
}
