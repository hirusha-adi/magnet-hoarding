import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { createApp } from '../server/app.mjs'

const adminKey = 'test admin'
const uri = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=example'

function magnetForm(fields = {}, images = []) {
  const form = new FormData()
  for (const [name, value] of Object.entries({ title: 'Example', uri, ...fields })) {
    form.set(name, value)
  }
  for (const image of images) form.append('images', image, 'picture.png')
  return form
}

// A separate cookie jar for each visitor, talking to the actual HTTP server.
function client(url, extraHeaders = {}) {
  let cookie
  async function request(method, path, data, status) {
    const headers = { ...extraHeaders }
    if (path !== '/agent/magnets') headers['X-Requested-With'] = 'Magnet'
    if (cookie) headers.Cookie = cookie
    const isJson = data !== undefined && !(data instanceof FormData)
    if (isJson) headers['Content-Type'] = 'application/json'
    const res = await fetch(url + '/api' + path, {
      method, headers, body: isJson ? JSON.stringify(data) : data,
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    if (status !== undefined) assert.equal(res.status, status, method + ' ' + path)
    else assert.ok(res.ok, `${method} ${path} returned ${res.status}`)
    if (res.status === 204) return
    if (res.headers.get('content-type')?.startsWith('image/')) return res.blob()
    const body = await res.json()
    if (!res.ok) assert.ok(body.error)
    if (res.status === 429) {
      assert.ok(Number.isInteger(body.retryAfter) && body.retryAfter > 0)
      assert.equal(res.headers.get('Retry-After'), String(body.retryAfter))
    }
    return body
  }
  return {
    get: (path, status) => request('GET', path, undefined, status),
    post: (path, data, status) => request('POST', path, data, status),
    put: (path, data, status) => request('PUT', path, data, status),
    delete: (path, status = 204) => request('DELETE', path, undefined, status),
  }
}

async function setup(t, options = {}) {
  const databaseDir = await mkdtemp(join(tmpdir(), 'magnets-test-'))
  const app = createApp({ databaseDir, adminKey, secureCookies: false, ...options })
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    app.locals.db.close()
    await rm(databaseDir, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const admin = client(url)
  const { user } = await admin.post('/login', { key: adminKey })
  assert.equal(user.role, 'admin')
  return { admin, url, databaseDir }
}

test('direct IP limits ignore forwarded addresses and refill gradually', async t => {
  let now = 0
  const { url } = await setup(t, { rateLimits: { requests: 3, login: 2 }, now: () => now })
  // Setup used one successful login. The second attempt counts even though it failed.
  await client(url, { 'X-Forwarded-For': '192.0.2.1' }).post('/login', { key: 'wrong' }, 401)
  const guest = client(url, { 'X-Forwarded-For': '192.0.2.2' })
  assert.equal((await guest.post('/login', { key: adminKey }, 429)).retryAfter, 30)
  assert.equal((await guest.get('/session', 429)).retryAfter, 20)
  assert.equal((await fetch(url + '/healthz')).status, 200)
  now = 19_999
  assert.equal((await guest.get('/session', 429)).retryAfter, 1)
  now = 20_000
  await guest.get('/session')
  now = 40_000
  await guest.post('/login', { key: adminKey })
  await guest.get('/session', 429)
})

test('HTTPS trusts one proxy hop and groups IPv6 clients by /64', async t => {
  const { url } = await setup(t, { origin: 'https://magnets.plzhack.me', rateLimits: { requests: 1 } })
  const via = chain => client(url, { 'X-Forwarded-For': chain })
  await via('192.0.2.1, 2001:db8:1:2::1').get('/session')
  await via('192.0.2.2, 2001:0db8:0001:0002:abcd::3').get('/session', 429)
  await via('192.0.2.2, 2001:db8:1:3::1').get('/session')
})

test('successful logins refund the failure quota and hourly comment limits survive minute refills', async t => {
  let now = 0
  const rateLimits = { failures: 1, login: 12, comments_hourly: 1 }
  const { admin, url } = await setup(t, { rateLimits, now: () => now })
  const guest = client(url)
  await guest.post('/login', { key: 'wrong' }, 401)
  assert.equal((await guest.post('/login', { key: adminKey }, 429)).retryAfter, 900)
  const { magnet } = await admin.post('/magnets', magnetForm())
  const path = '/magnets/' + magnet.id + '/comments'
  await admin.post(path, { body: 'one' })
  now = 900_000
  await guest.post('/login', { key: adminKey })
  assert.equal((await guest.post(path, { body: 'early' }, 429)).retryAfter, 2700)
  now = 3_600_000
  await guest.post(path, { body: 'two' })
})

test('read, image and comment limits are separate and shared across sessions of a key', async t => {
  const { admin, url } = await setup(t, { rateLimits: { reads: 2, images: 1, comments: 1 } })
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer()
  const { magnet } = await admin.post('/magnets', magnetForm({}, [new Blob([png])]))
  const path = '/magnets/' + magnet.id
  const image = '/images/' + magnet.images[0]
  const first = client(url), second = client(url), other = client(url)
  await admin.post('/keys', { key: 'a', name: 'Reader' })
  await admin.post('/keys', { key: 'b', name: 'Reader' })
  await first.post('/login', { key: 'a' })
  await second.post('/login', { key: 'a' })
  await other.post('/login', { key: 'b' })
  await first.get('/magnets')
  await second.get('/tags')
  await first.get(path, 429)
  await first.get(image + '?thumbnail=1')
  await second.get(image, 429)
  await first.post(path + '/comments', { body: 'one' })
  await second.post(path + '/comments', { body: 'blocked' }, 429)
  await other.get(image)
  await other.post(path + '/comments', { body: 'two' })
  assert.deepEqual((await other.get(path)).comments.map(c => c.body), ['one', 'two'])
})

test('admin throttling precedes multipart parsing and leaves stored data intact', async t => {
  let now = 0
  const { admin } = await setup(t, { rateLimits: { admin: 2, keys: 1 }, now: () => now })
  await admin.post('/keys', { key: 'reader' })
  const { magnet } = await admin.post('/magnets', magnetForm())
  const path = '/magnets/' + magnet.id
  // This exceeds the multipart file limit and would otherwise produce a 400.
  await admin.put(path, magnetForm({}, Array(11).fill(new Blob(['invalid']))), 429)
  await admin.delete(path, 429)
  assert.deepEqual((await admin.get(path)).magnet, magnet)
  now = 30_000
  assert.equal((await admin.post('/keys', { key: 'blocked' }, 429)).retryAfter, 30)
  assert.equal((await admin.get('/keys')).keys.length, 1)
  now = 60_000
  await admin.delete(path)
})

test('key-only sessions, exact free-form key matching and immediate revocation', async t => {
  const { admin, url, databaseDir } = await setup(t)
  assert.ok((await stat(join(databaseDir, 'magnets.sqlite'))).size)
  assert.equal((await fetch(url + '/healthz')).status, 200)
  const guest = client(url)
  assert.equal((await guest.get('/session')).user, null)
  await guest.get('/magnets', 401)
  await guest.get('/keys', 401)
  const withoutHeader = await fetch(url + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: adminKey }),
  })
  assert.equal(withoutHeader.status, 403)

  const value = '  🔑 $()  '
  const { key } = await admin.post('/keys', { key: value })
  assert.ok(key.name)
  await admin.post('/keys', { key: adminKey }, 409)
  await admin.post('/keys', { key: value }, 409)
  await guest.post('/login', { key: value.trim() }, 401)
  await guest.post('/login', { key: value })
  assert.deepEqual((await guest.get('/session')).user, { role: 'member', name: key.name })
  const { keys } = await admin.get('/keys')
  assert.equal(keys.length, 1)
  assert.ok(keys[0].lastUsedAt)
  assert.ok(!JSON.stringify(keys).includes(value))
  await guest.get('/keys', 403)
  await guest.post('/keys', { key: 'b' }, 403)
  await guest.delete('/keys/' + key.id, 403)
  await admin.delete('/keys/' + key.id)
  await guest.get('/magnets', 401)
  await guest.post('/login', { key: value }, 401)
  await admin.post('/logout', undefined, 204)
  await admin.get('/keys', 401)
})

async function createAgent(admin, url, name = 'Importer') {
  const { token, agent } = await admin.post('/agent-tokens', { name }, 201)
  const importer = client(url, { Authorization: 'Bearer ' + token })
  return { token, agent, importer }
}

function runSkill(origin, token, data) {
  const script = fileURLToPath(new URL('../skills/magnet-add/scripts/add-magnet.mjs', import.meta.url))
  const env = { MAGNET_BASE_URL: origin, MAGNET_AGENT_TOKEN: token }
  return new Promise(resolve => {
    const child = execFile(process.execPath, [script], { env }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr })
    })
    child.stdin.end(JSON.stringify(data))
  })
}

test('the agent skill returns links, respects limits and keeps secrets out of its output', async t => {
  const { admin, url } = await setup(t, { rateLimits: { admin: 2 }, now: () => 0 })
  const { token, agent } = await createAgent(admin, url)
  const body = { uri: uri + '&tr=https%3A%2F%2Fexample.org', tags: ['α', 'C++'], description: 'A "demo"' }
  const run = async (origin = url, credential = token) => {
    const result = await runSkill(origin, credential, body)
    assert.ok(!result.stdout.includes(token) && !result.stderr.includes(token))
    assert.ok(!result.stdout.includes(uri) && !result.stderr.includes(uri))
    return result
  }
  assert.match((await run('http://example.invalid')).stderr, /HTTPS/)
  assert.match((await run(url, '')).stderr, /MAGNET_AGENT_TOKEN/)
  const saved = await run()
  assert.equal(saved.code, 0, saved.stderr)
  const { id } = JSON.parse(saved.stdout)
  const receipt = { id, created: true, url: url + '/#magnet/' + id }
  assert.deepEqual(JSON.parse(saved.stdout), receipt)
  assert.deepEqual(JSON.parse((await run()).stdout), { ...receipt, created: false })
  const { magnet } = await admin.get('/magnets/' + id)
  for (const [key, value] of Object.entries(body)) assert.deepEqual(magnet[key], value)
  assert.match((await run()).stderr, /Retry after 30 seconds/)
  await admin.delete('/agent-tokens/' + agent.id)
  const rejected = await run()
  assert.equal(rejected.code, 1)
  assert.match(rejected.stderr, /rejected/)
})

test('only admins manage agent tokens and bearer access is limited to submissions', async t => {
  const { admin, url } = await setup(t)
  const { token, agent, importer } = await createAgent(admin, url)
  assert.ok(token && agent.id && agent.createdAt)
  assert.equal(agent.name, 'Importer')
  assert.equal(agent.lastUsedAt, null)
  assert.deepEqual(Object.keys(agent).sort(), ['createdAt', 'id', 'lastUsedAt', 'name'])
  assert.deepEqual(await admin.get('/agent-tokens'), { tokens: [agent] })

  await admin.post('/keys', { key: 'reader' })
  const visitor = client(url)
  for (const status of [401, 403]) {
    if (status === 403) await visitor.post('/login', { key: 'reader' })
    await visitor.get('/agent-tokens', status)
    await visitor.post('/agent-tokens', { name: 'Denied' }, status)
    await visitor.delete('/agent-tokens/' + agent.id, status)
  }
  await importer.post('/login', { key: token }, 401)
  await importer.get('/magnets', 401)
  await importer.post('/magnets', magnetForm(), 401)
  await admin.post('/agent/magnets', { uri }, 401)
  await client(url, { Authorization: 'Bearer invalid' }).post('/agent/magnets', { uri }, 401)
  await importer.post('/agent/magnets', { uri }, 201)
  assert.ok((await admin.get('/agent-tokens')).tokens[0].lastUsedAt)
  await admin.delete('/agent-tokens/' + agent.id)
  await importer.post('/agent/magnets', { uri }, 401)
  assert.deepEqual((await admin.get('/agent-tokens')).tokens, [])
})

test('agent JSON submissions validate fields, use display names and preserve existing metadata', async t => {
  const { admin, url } = await setup(t)
  const { importer } = await createAgent(admin, url)
  const submit = (data, status) => importer.post('/agent/magnets', data, status)
  await submit(magnetForm(), 415)
  await submit({ uri: 'https://example.org/', title: 'Bad URI' }, 400)
  await submit({ uri: uri.split('&')[0] }, 400)
  await submit({ uri, tags: '["Cinema"]' }, 400)
  await submit({ uri, tags: ['ok', 1] }, 400)
  await submit({ uri, images: [] }, 400)
  assert.equal((await admin.get('/magnets')).total, 0)

  const fields = { uri, title: 'Title', description: 'Details', tags: ['Cinema', 'TV'] }
  const { id } = await submit(fields, 201)
  assert.deepEqual(await submit({ uri, title: 'Different' }, 200), { id, created: false })
  const { magnet } = await admin.get('/magnets/' + id)
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(magnet[key], value)
  const auto = await submit({ uri: uri + '%20file' }, 201)
  assert.deepEqual(auto, { id: auto.id, created: true })
  assert.equal((await admin.get('/magnets/' + auto.id)).magnet.title, 'example file')
  assert.equal((await admin.get('/magnets')).total, 2)
})

test('each agent gets a separate write quota from the admin and other agents', async t => {
  const { admin, url } = await setup(t, { rateLimits: { admin: 2 }, now: () => 0 })
  const { importer: first } = await createAgent(admin, url, 'First')
  const { importer: second } = await createAgent(admin, url, 'Second')
  await first.post('/agent/magnets', { uri }, 201)
  await first.post('/agent/magnets', { uri: uri + '2' }, 201)
  await first.post('/agent/magnets', { uri: uri + '3' }, 429)
  await second.post('/agent/magnets', { uri: uri + '3' }, 201)
})

test('members can read and comment, only admins can manage entries and moderate', async t => {
  const { admin, url } = await setup(t)
  await admin.post('/keys', { name: 'Alice', key: 'a', role: 'admin' })
  const member = client(url)
  await member.post('/login', { key: 'a' })
  await member.post('/magnets', magnetForm(), 403)
  const { magnet } = await admin.post('/magnets', magnetForm())
  const path = '/magnets/' + magnet.id
  assert.equal((await member.get(path)).magnet.uri, uri)
  await member.put(path, magnetForm(), 403)
  await member.delete(path, 403)
  await client(url).post(path + '/comments', { body: 'hi' }, 401)
  await member.post(path + '/comments', { body: '   ' }, 400)
  const { comment } = await member.post(path + '/comments', { author: 'Admin', body: 'hi' })
  assert.equal(comment.author, 'Alice')
  assert.equal(comment.role, 'member')
  assert.deepEqual((await admin.get(path)).comments, [comment])
  assert.equal((await member.get('/magnets')).magnets[0].commentCount, 1)
  await member.delete(path + '/comments/' + comment.id, 403)
  await admin.delete(path + '/comments/' + comment.id)
  assert.equal((await member.get(path)).magnet.commentCount, 0)
})

test('validated magnets, literal search across fields, sorting and pagination', async t => {
  const { admin } = await setup(t)
  await admin.post('/magnets', magnetForm({ title: '  ' }), 400)
  await admin.post('/magnets', magnetForm({ uri: 'https://example.org/' }), 400)
  await admin.post('/magnets', magnetForm({ uri: 'magnet:?dn=empty' }), 400)
  for (let i = 1; i <= 25; i++) {
    await admin.post('/magnets', magnetForm({
      title: 'Item ' + String(i).padStart(2, '0'), uri: uri + i,
      description: i === 1 ? '100%_complete' : '', tags: '["Batch"]',
    }))
  }
  const page = await admin.get('/magnets?sort=title')
  assert.equal(page.total, 25)
  assert.equal(page.magnets.length, 24)
  assert.equal(page.magnets[0].title, 'Item 01')
  assert.equal((await admin.get('/magnets')).magnets[0].title, 'Item 25')
  assert.equal((await admin.get('/magnets?sort=oldest')).magnets[0].title, 'Item 01')
  const next = await admin.get('/magnets?sort=title&page=2&tag=batch&q=Item')
  assert.equal(next.total, 25)
  assert.deepEqual(next.magnets.map(m => m.title), ['Item 25'])
  await admin.get('/magnets?page=1.5', 400)
  assert.equal((await admin.get('/magnets?q=ITEM%200')).total, 9)
  assert.equal((await admin.get('/magnets?q=%25_')).total, 1)
  assert.equal((await admin.get('/magnets?q=example22')).total, 1)
})

test('members can browse tag counts, filter by an exact tag and search within it', async t => {
  const { admin, url } = await setup(t)
  const member = client(url)
  await member.get('/tags', 401)
  await admin.post('/keys', { key: 'reader' })
  await member.post('/login', { key: 'reader' })
  const tag = 'Cinéma & TV'
  const { magnet } = await admin.post('/magnets', magnetForm({
    title: 'Bravo', tags: JSON.stringify(['  Cinéma   & TV ', 'CINÉMA & TV', 'zine']),
  }))
  const path = '/magnets/' + magnet.id
  await admin.post('/magnets', magnetForm({ title: 'Alpha', tags: '["cinéma & tv","Journal"]' }))
  await member.put(path, magnetForm({ tags: '[]' }), 403)
  assert.deepEqual((await member.get('/tags')).tags, [
    { name: tag, count: 2 }, { name: 'Journal', count: 1 }, { name: 'zine', count: 1 },
  ])
  assert.deepEqual((await member.get(path)).magnet.tags, [tag, 'zine'])
  const filter = '/magnets?tag=' + encodeURIComponent(tag.toUpperCase())
  const results = await member.get(filter + '&sort=title&page=1')
  assert.deepEqual(results.magnets.map(m => m.title), ['Alpha', 'Bravo'])
  assert.ok(results.magnets.every(m => m.tags.includes(tag)))
  assert.equal((await member.get('/magnets?tag=ciné')).total, 0)
  assert.equal((await member.get('/magnets?q=CINÉ')).total, 2)
  assert.equal((await member.get(filter + '&q=zine')).total, 1)
  assert.equal((await member.get('/magnets?tag=journal&q=Bravo')).total, 0)

  const revised = await admin.put(path, magnetForm({ title: 'Revised' }))
  assert.deepEqual(revised.magnet.tags, magnet.tags)
  await admin.put(path, magnetForm({ tags: '["journal"]' }))
  assert.equal((await member.get(filter)).total, 1)
  await admin.delete('/magnets/' + results.magnets[0].id)
  assert.deepEqual((await member.get('/tags')).tags, [{ name: 'Journal', count: 1 }])
  await admin.put(path, magnetForm({ tags: '[]' }))
  assert.deepEqual((await member.get(path)).magnet.tags, [])
  assert.deepEqual((await member.get('/tags')).tags, [])
})

test('invalid tag edits leave the existing tags intact', async t => {
  const { admin } = await setup(t)
  const names = Array.from({ length: 32 }, (_, i) => String(i).padStart(64, 'x'))
  const { magnet } = await admin.post('/magnets', magnetForm({ tags: JSON.stringify(names) }))
  assert.equal(magnet.tags.length, 32)
  const path = '/magnets/' + magnet.id
  const invalid = ['[', '{}', '["ok",0]', '[" "]', JSON.stringify(['x'.repeat(65)]), JSON.stringify([...names, 'extra'])]
  for (const tags of invalid) {
    await admin.put(path, magnetForm({ tags }), 400)
  }
  assert.deepEqual((await admin.get(path)).magnet.tags, magnet.tags)
})

test('private multi-image attachments, atomic replacement and cleanup', async t => {
  const { admin, url } = await setup(t)
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'red' } }).png().toBuffer()
  const image = new Blob([png], { type: 'image/png' })
  const fake = new Blob(['not an image'], { type: 'image/png' })
  const { magnet } = await admin.post('/magnets', magnetForm({}, [image, image]))
  const path = '/magnets/' + magnet.id
  assert.equal(magnet.images.length, 2)
  const [first, second] = magnet.images
  await client(url).get('/images/' + first, 401)
  const photo = await admin.get('/images/' + first)
  assert.equal(photo.type, 'image/webp')
  assert.equal((await sharp(await photo.arrayBuffer()).metadata()).width, 3)

  const fields = {
    title: 'Revised', description: '', tags: '["Art"]',
    imageOrder: JSON.stringify([null, second]), updatedAt: magnet.updatedAt,
  }
  await admin.put(path, magnetForm(fields, [fake]), 400)
  await admin.put(path, magnetForm(fields), 400)
  await admin.put(path, magnetForm({ ...fields, updatedAt: 'stale' }, [image]), 409)
  await admin.put(path, magnetForm(fields, Array(10).fill(image)), 400)
  await admin.post('/magnets', magnetForm(fields), 400)
  assert.deepEqual((await admin.get(path)).magnet, magnet)
  const { magnet: updated } = await admin.put(path, magnetForm(fields, [image]))
  assert.equal(updated.title, fields.title)
  assert.deepEqual(updated.tags, ['Art'])
  assert.equal(updated.images.length, 2)
  assert.equal(updated.images[1], second)
  await admin.get('/images/' + first, 404)
  await admin.delete(path)
  await admin.get(path, 404)
  for (const id of updated.images) await admin.get('/images/' + id, 404)
})

test('private image previews fit 640 px without upscaling small images', async t => {
  const { admin, url } = await setup(t)
  const uploads = []
  for (const width of [400, 20]) {
    const png = await sharp({ create: { width, height: width * 2, channels: 3, background: 'gray' } }).png().toBuffer()
    uploads.push(new Blob([png], { type: 'image/png' }))
  }
  const { magnet } = await admin.post('/magnets', magnetForm({}, uploads))
  const [large, small] = magnet.images.map(id => '/images/' + id)
  await client(url).get(large + '?thumbnail=1', 401)
  async function dimensions(path) {
    const blob = await admin.get(path)
    const { width, height } = await sharp(await blob.arrayBuffer()).metadata()
    return [width, height]
  }
  assert.deepEqual(await dimensions(large), [400, 800])
  assert.deepEqual(await dimensions(large + '?thumbnail=1'), [320, 640])
  assert.deepEqual(await dimensions(small + '?thumbnail=1'), [20, 40])
})

test('HTTPS origin, session cookies and key rotation across restarts', async t => {
  const databaseDir = await mkdtemp(join(tmpdir(), 'magnets-restart-'))
  const origin = 'https://magnets.plzhack.me'
  const headers = { 'X-Requested-With': 'Magnet', 'Content-Type': 'application/json', origin }
  let app, server, url
  async function start(key) {
    app = createApp({ databaseDir, adminKey: key, origin })
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    url = 'http://127.0.0.1:' + server.address().port
  }
  async function stop() {
    await new Promise(resolve => server.close(resolve))
    app.locals.db.close()
  }
  t.after(async () => {
    if (server?.listening) await stop()
    await rm(databaseDir, { recursive: true, force: true })
  })
  await start(adminKey)
  const login = { method: 'POST', headers, body: JSON.stringify({ key: adminKey }) }
  const other = await fetch(url + '/api/login', {
    ...login, headers: { ...headers, origin: 'https://other.example' },
  })
  assert.equal(other.status, 403)
  const admin = await fetch(url + '/api/login', login)
  const cookie = admin.headers.get('set-cookie')
  assert.match(cookie, /^__Host-magnet_session=/)
  assert.match(cookie, /; HttpOnly/)
  assert.match(cookie, /; Secure/)
  assert.match(cookie, /; SameSite=Lax/)
  const session = { headers: { cookie: cookie.split(';')[0] } }
  const withoutHeader = await fetch(url + '/api/agent-tokens', {
    method: 'POST', headers: { ...session.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Denied' }),
  })
  assert.equal(withoutHeader.status, 403)
  const { token } = await createAgent(client(url, session.headers), url)
  const bearer = { Authorization: 'Bearer ' + token }
  await stop()
  await start(adminKey)
  assert.equal((await fetch(url + '/api/keys', session)).status, 200)
  await client(url, bearer).post('/agent/magnets', { uri }, 201)
  await stop()
  await start('changed')
  assert.equal((await fetch(url + '/api/keys', session)).status, 401)
  await client(url, bearer).post('/agent/magnets', { uri }, 401)
  assert.equal((await fetch(url + '/api/login', login)).status, 401)
  await client(url).post('/login', { key: 'changed' })
})
