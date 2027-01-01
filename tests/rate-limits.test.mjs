import assert from 'node:assert/strict'
import test from 'node:test'
import { createRateLimits, limitConcurrency } from '../server/rate-limits.mjs'

test('invalid quota settings fail during startup', () => {
  for (const login of [0, -2, 1.2, 'invalid']) {
    assert.throws(() => createRateLimits({ login }), /RATE_LIMIT_LOGIN/)
  }
})

test('expensive jobs share a concurrency cap and return slots on errors', async () => {
  const reserve = limitConcurrency(1)
  const job = Promise.withResolvers()
  const first = reserve(() => job.promise)()
  const headers = new Map()
  const response = {
    set: (key, value) => headers.set(key, value),
    status(code) { this.code = code; return this },
    json(body) { this.body = body },
  }
  await reserve(() => assert.fail('unexpected second job'))(null, response)
  assert.equal(response.code, 429)
  assert.equal(response.body.retryAfter, 1)
  assert.equal(headers.get('Retry-After'), '1')

  job.reject(new Error('job failed'))
  await assert.rejects(first, /job failed/)
  let completed = 0
  const next = reserve(async () => { completed++ })
  await next()
  await next()
  assert.equal(completed, 2)
})
