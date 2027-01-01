import { createApp } from './app.mjs'

process.umask(0o077)
const app = createApp({
  databaseDir: process.env.DATABASE_DIR || './database',
  adminKey: process.env.ADMIN_KEY,
  origin: process.env.APP_ORIGIN,
})
const host = process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 3984)
const server = app.listen(port, host, error => {
  if (error) throw error
  console.log(`Magnets is listening on ${host}:${server.address().port}`)
})

function shutdown() {
  server.close(() => app.locals.db.close())
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
