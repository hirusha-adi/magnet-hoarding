import { createServer } from 'vite'
import { createApp } from '../server/app.mjs'

process.umask(0o077)
const app = createApp({
  databaseDir: process.env.DATABASE_DIR || './database',
  adminKey: process.env.ADMIN_KEY,
})

const vite = await createServer({
  plugins: [{
    name: 'library-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url.startsWith('/api/') || req.url === '/healthz') return app(req, res)
        next()
      })
    },
  }],
})
await vite.listen()
vite.printUrls()
