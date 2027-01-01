import { useEffect, useState } from 'react'

export type User = { name: string; role: 'admin' | 'member' }
export type AccessKey = { id: number; name: string; createdAt: string; lastUsedAt: string | null }
export type TagSummary = { name: string; count: number }
export type Magnet = {
  id: number
  title: string
  uri: string
  description: string
  tags: string[]
  createdAt: string
  updatedAt: string
  images: number[]
  commentCount: number
}
export type Comment = {
  id: number
  author: string
  role: User['role']
  body: string
  createdAt: string
}

export function imageUrl(id: number, thumbnail = false) {
  return '/api/images/' + id + (thumbnail ? '?thumbnail=1' : '')
}

export async function api<T = void>(
  path: string, method = 'GET', body?: object, signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers({ 'X-Requested-With': 'Magnet' })
  if (body && !(body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const response = await fetch('/api' + path, {
    method, headers, signal,
    body: body instanceof FormData ? body : JSON.stringify(body),
  })
  if (response.status === 204) return undefined as T
  if (response.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'))
  const data = await response.json().catch(() => {
    throw new Error('Could not reach the library. Try again in a moment.')
  })
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.')
  return data
}

export function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message : 'Could not reach the library. Check your connection and try again.'
}

// Cancel obsolete requests when changing a search, page or selected magnet.
export function useQuery<T>(path: string, revision = 0) {
  const [result, setResult] = useState<{path: string; data?: T; error?: string}>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<T>(path, 'GET', undefined, controller.signal)
      .then(data => setResult({ path, data }))
      .catch(error => {
        if (!controller.signal.aborted) setResult({ path, error: errorText(error) })
      })
    return () => controller.abort()
  }, [path, revision, attempt])
  return {
    data: result?.path === path ? result.data : undefined,
    error: result?.path === path ? result.error : undefined,
    refresh: () => setAttempt(value => value + 1),
  }
}
