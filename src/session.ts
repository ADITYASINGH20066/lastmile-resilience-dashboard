import type { RoleKey } from './types/api'

// Same origin in production (FastAPI serves the built app); local API in development.
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL
  ?? (import.meta.env.DEV ? 'http://127.0.0.1:8000/api' : '/api')

type Tokens = { access_token: string; refresh_token: string | null }

export type CurrentUser = {
  id: string
  email: string | null
  full_name: string | null
  role: RoleKey
  village_id: string | null
}

const STORAGE_KEY = 'sentinel-x-session'
export const SIGNED_OUT_EVENT = 'sentinel-x-signed-out'

function readTokens(): Tokens | null {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Tokens | null
  } catch {
    return null
  }
}

export function hasSession() {
  return readTokens() !== null
}

export function signOut() {
  localStorage.removeItem(STORAGE_KEY)
  window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
}

async function errorMessage(response: Response) {
  const body = await response.json().catch(() => null) as { detail?: unknown } | null
  return typeof body?.detail === 'string' ? body.detail : `Request failed (${response.status})`
}

async function send(path: string, options: RequestInit, token?: string) {
  const headers = new Headers(options.headers)
  headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  try {
    return await fetch(`${API_BASE_URL}${path}`, { ...options, headers })
  } catch {
    throw new Error('Cannot reach the SENTINEL-X server. Check your connection and try again.')
  }
}

// Refresh tokens are single use, so requests that expire together share one refresh.
let refreshing: Promise<Tokens | null> | null = null

async function refresh(expired: Tokens): Promise<Tokens | null> {
  const stored = readTokens()
  if (stored && stored.access_token !== expired.access_token) return stored // another tab refreshed
  if (!expired.refresh_token) return null
  const response = await send('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: expired.refresh_token }),
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error(await errorMessage(response))
  const next = await response.json() as Tokens
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  return next
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const tokens = readTokens()
  let response = await send(path, options, tokens?.access_token)
  if (response.status === 401 && tokens) {
    refreshing ??= refresh(tokens).finally(() => { refreshing = null })
    const next = await refreshing
    if (next) response = await send(path, options, next.access_token)
    if (response.status === 401) {
      signOut()
      throw new Error('Your session has expired. Please sign in again.')
    }
  }
  if (!response.ok) throw new Error(await errorMessage(response))
  return response.json() as Promise<T>
}

async function startSession(path: string, payload: unknown) {
  const response = await send(path, { method: 'POST', body: JSON.stringify(payload) })
  if (!response.ok) throw new Error(await errorMessage(response))
  localStorage.setItem(STORAGE_KEY, JSON.stringify(await response.json()))
}

export function signIn(email: string, password: string) {
  return startSession('/auth/login', { email, password })
}

export function signInDemo(role: RoleKey) {
  return startSession('/auth/demo', { role })
}

export function getAuthConfig() {
  return apiRequest<{ demo_mode: boolean }>('/auth/config')
}

export function getCurrentUser() {
  return apiRequest<CurrentUser>('/auth/me')
}
