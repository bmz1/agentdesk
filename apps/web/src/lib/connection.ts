export interface Connection {
  readonly url: string
  readonly token: string
}

const STORAGE_KEY = "agentdesk.connection"

/**
 * Resolves the local daemon connection synchronously:
 *  - When served directly by the daemon (`agentdesk ui`): `/?token=<token>` uses `window.location.origin`.
 *  - In Vite dev mode (`pnpm dev:web`): `/?daemon=http://127.0.0.1:4317&token=<token>`.
 *  - Persists to sessionStorage and strips credentials from the URL bar.
 */
export const resolveConnection = (): Connection | null => {
  const params = new URLSearchParams(window.location.search)
  const token = params.get("token")
  const daemon = params.get("daemon")
  if (token) {
    const url = (daemon || window.location.origin).replace(/\/+$/, "")
    const conn: Connection = { url, token }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(conn))
    params.delete("daemon")
    params.delete("token")
    const qs = params.toString()
    window.history.replaceState(null, "", window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash)
    return conn
  }
  const stored = sessionStorage.getItem(STORAGE_KEY)
  if (!stored) return null
  try {
    return JSON.parse(stored) as Connection
  } catch {
    return null
  }
}

export const saveConnection = (conn: Connection) => {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(conn))
}

export const clearConnection = () => {
  sessionStorage.removeItem(STORAGE_KEY)
}

export const openExternal = (url: string) => {
  window.open(url, "_blank", "noopener,noreferrer")
}
