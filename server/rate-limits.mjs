import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'

const minute = 60_000
const maxIdentities = 10_000

function network(req) {
  // Express resolves the trusted hop. Never take the leftmost forwarded value ourselves.
  const ip = req.ip
  const address = ipaddr.process(isIP(ip) ? ip : req.socket.remoteAddress)
  // process() also maps IPv4-mapped IPv6 addresses to their IPv4 equivalent.
  return address.kind() === 'ipv6' ? address.parts.slice(0, 4).join(':') : address.toString()
}

function reject(res, waitMs) {
  const retryAfter = Math.max(1, Math.ceil(waitMs / 1000))
  res.set('Retry-After', String(retryAfter))
  res.set('Cache-Control', 'private, no-store')
  res.status(429).json({
    error: 'Too many requests. Try again in ' + retryAfter + (retryAfter === 1 ? ' second.' : ' seconds.'),
    retryAfter,
  })
}

// A burst may fit a rate limit but still exhaust memory if all jobs run at once.
// Hold the slot until processing finishes, even if the client disconnects.
export function limitConcurrency(max) {
  let active = 0
  return handler => async (req, res) => {
    if (active >= max) return reject(res, 1000)
    active++
    try {
      await handler(req, res)
    } finally {
      active--
    }
  }
}

// Each request costs one period of credit. Refill in integer units to avoid
// rounding errors at the exact instant the next request becomes affordable.
function bucket(limit, period, refundSuccess = false) {
  const entries = new Map()
  const capacity = period * limit
  return (identity, now) => {
    // Last-use ordering makes fully refilled entries cheap to discard.
    for (const [key, state] of entries) {
      if (now - state.last < period) break
      entries.delete(key)
    }
    const state = entries.get(identity) ?? { last: now, credit: capacity }
    if (entries.size >= maxIdentities && !entries.has(identity)) {
      return { wait: entries.values().next().value.last + period - now }
    }
    const credit = Math.min(capacity, state.credit + Math.max(0, now - state.last) * limit)
    if (credit < period) return { wait: (period - credit) / limit }
    return {
      wait: 0,
      spend(res) {
        state.last = now
        state.credit = credit - period
        entries.delete(identity)
        entries.set(identity, state)
        if (refundSuccess) {
          // Reserve a slot while the credential check is in flight.
          res.once('finish', () => {
            if (res.statusCode === 200 || res.statusCode === 429) {
              state.credit = Math.min(capacity, state.credit + period)
            }
          })
        }
      },
    }
  }
}

export function createRateLimits(overrides = {}, now = Date.now) {
  function quota(name, fallback, period = minute) {
    const variable = 'RATE_LIMIT_' + name.toUpperCase()
    const value = Number(overrides[name] ?? (process.env[variable] || fallback))
    if (!Number.isSafeInteger(value) || value < 1 || !Number.isSafeInteger(value * period)) {
      throw new Error(variable + ' must be a positive integer within range.')
    }
    return bucket(value, period, name === 'failures')
  }

  function check(identify, ...quotas) {
    return (req, res, next) => {
      const identity = identify(req)
      const time = now()
      const checks = quotas.map(quota => quota(identity, time))
      const wait = Math.max(...checks.map(result => result.wait))
      if (wait > 0) return reject(res, wait)
      for (const result of checks) result.spend(res)
      next()
    }
  }

  const byKey = req => req.keyId
  const admin = quota('admin', 40)
  return {
    requests: check(network, quota('requests', 600)),
    login: check(network, quota('login', 12), quota('failures', 30, 15 * minute)),
    reads: check(byKey, quota('reads', 120)),
    images: check(byKey, quota('images', 300)),
    comments: check(byKey, quota('comments', 6), quota('comments_hourly', 30, 60 * minute)),
    admin: check(byKey, admin),
    keys: check(byKey, admin, quota('keys', 12)),
  }
}
