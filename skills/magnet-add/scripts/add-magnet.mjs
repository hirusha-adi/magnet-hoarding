import { readFileSync } from 'node:fs'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function configuredOrigin(value) {
  if (!value || !URL.canParse(value)) fail('Configure MAGNET_BASE_URL with the library origin.')
  const url = new URL(value)
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    fail('Use HTTPS for MAGNET_BASE_URL. HTTP is allowed only on loopback.')
  }
  if (url.href !== url.origin + '/') {
    fail('MAGNET_BASE_URL must be an origin without credentials, path, query or fragment.')
  }
  return url.origin
}

const origin = configuredOrigin(process.env.MAGNET_BASE_URL)
const token = process.env.MAGNET_AGENT_TOKEN
if (!/^mag_[a-zA-Z0-9_-]{43}$/.test(token ?? '')) {
  fail('Configure MAGNET_AGENT_TOKEN with a token from Admin panel → Agent tokens.')
}

let body
try {
  body = JSON.parse(readFileSync(0, 'utf8'))
} catch {
  fail('Supply one JSON object on standard input.')
}
if (typeof body?.uri !== 'string' || !/^magnet:\?/i.test(body.uri.trim()) ||
    Object.keys(body).some(key => !['uri', 'title', 'description', 'tags'].includes(key))) {
  fail('Supply a magnet URI in "uri". Optional fields are title, description and tags.')
}
if (body.title === undefined && !new URL(body.uri.trim()).searchParams.get('dn')?.trim()) {
  fail('Supply a title for a magnet without a display name.')
}

const unknown = 'Submission outcome unknown. Check the connection and retry with the exact same URI.'
const response = await fetch(origin + '/api/agent/magnets', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  redirect: 'error',
  signal: AbortSignal.timeout(15_000),
}).catch(() => fail(unknown))

if (response.status === 429) {
  const seconds = Number(response.headers.get('Retry-After'))
  fail(Number.isSafeInteger(seconds) && seconds > 0
    ? 'Rate limited. Retry after ' + seconds + ' seconds.'
    : 'Rate limited. Try again later.')
}
if (response.status === 401) fail('Agent token rejected. Check MAGNET_AGENT_TOKEN or create a replacement.')
if (response.status === 400) fail('Invalid submission. Check the xt parameter, title, description and tags.')
if (![200, 201].includes(response.status)) fail('HTTP ' + response.status + '. ' + unknown)

const result = await response.json().catch(() => fail(unknown))
if (!Number.isSafeInteger(result?.id) || result.id <= 0 || result.created !== (response.status === 201)) {
  fail(unknown)
}
const { id, created } = result
console.log(JSON.stringify({ id, created, url: origin + '/#magnet/' + id }))
