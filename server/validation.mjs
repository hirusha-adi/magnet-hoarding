export class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function readText(value, label, limit, optional = false) {
  if (optional && value == null) return ''
  if (typeof value !== 'string' || (!optional && !value.trim())) {
    throw new RequestError(400, `${label} is required.`)
  }
  if (value.trim().length > limit || value.includes('\0')) {
    throw new RequestError(400, `Use up to ${limit} characters for ${label.toLowerCase()}.`)
  }
  return value.trim()
}

export function readId(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new RequestError(404, 'Not found.')
  }
  return Number(value)
}
