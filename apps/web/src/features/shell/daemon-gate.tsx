import { useReducer, useSyncExternalStore, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, setConnection } from "@/lib/api"
import { clearConnection, type Connection, resolveConnection, saveConnection } from "@/lib/connection"
import { subscribeNotices } from "@/lib/queries"

const initialConn = (): Connection | null => {
  const conn = resolveConnection()
  setConnection(conn)
  return conn
}

interface GateState {
  readonly conn: Connection | null
  readonly urlInput: string
  readonly tokenInput: string
  readonly error: string | null
  readonly connecting: boolean
}

type GateAction =
  | { type: "setUrl"; value: string }
  | { type: "setToken"; value: string }
  | { type: "start" }
  | { type: "connected"; conn: Connection }
  | { type: "failed"; error: string }

const initGate = (): GateState => {
  const conn = initialConn()
  return {
    conn,
    urlInput: conn?.url ?? window.location.origin,
    tokenInput: "",
    error: null,
    connecting: false
  }
}

const gateReducer = (state: GateState, action: GateAction): GateState => {
  switch (action.type) {
    case "setUrl":
      return { ...state, urlInput: action.value }
    case "setToken":
      return { ...state, tokenInput: action.value }
    case "start":
      return { ...state, connecting: true, error: null }
    case "connected":
      return { ...state, conn: action.conn, connecting: false, error: null }
    case "failed":
      return { ...state, connecting: false, error: action.error }
  }
}

let noticeConnected = false
const subscribeLiveNotices = (onStoreChange: () => void) =>
  subscribeNotices((connected) => {
    if (noticeConnected !== connected) {
      noticeConnected = connected
      onStoreChange()
    }
  })
const getNoticeSnapshot = () => noticeConnected

const NoticeSubscription = () => {
  useSyncExternalStore(subscribeLiveNotices, getNoticeSnapshot, getNoticeSnapshot)
  return null
}

export const DaemonGate = ({ children }: { children: ReactNode }) => {
  const [state, dispatch] = useReducer(gateReducer, undefined, initGate)

  const connect = async (e: React.FormEvent) => {
    e.preventDefault()
    const next: Connection = { url: state.urlInput.trim().replace(/\/+$/, ""), token: state.tokenInput.trim() }
    if (!next.url || !next.token) return
    dispatch({ type: "start" })
    setConnection(next)
    try {
      await api.info()
      saveConnection(next)
      dispatch({ type: "connected", conn: next })
    } catch (err) {
      setConnection(null)
      clearConnection()
      dispatch({ type: "failed", error: err instanceof Error ? err.message : "Failed to connect to daemon" })
    }
  }

  if (!state.conn) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6 text-fg">
        <form onSubmit={connect} className="w-full max-w-md space-y-4 rounded-xl border border-border bg-bg p-6">
          <div className="space-y-1">
            <h1 className="text-base font-semibold">Connect to AgentDesk daemon</h1>
            <p className="text-xs text-fg-muted">
              Run <code className="rounded bg-canvas px-1 py-0.5 font-mono">agentdesk ui</code> to open with your local token automatically,
              or paste your loopback URL and token below.
            </p>
          </div>
          <div className="space-y-2">
            <Input
              value={state.urlInput}
              onChange={(e) => dispatch({ type: "setUrl", value: e.target.value })}
              placeholder="http://127.0.0.1:4317"
            />
            <Input
              type="password"
              value={state.tokenInput}
              onChange={(e) => dispatch({ type: "setToken", value: e.target.value })}
              placeholder="Daemon token (~/.agentdesk/token)"
            />
          </div>
          {state.error && <p className="text-xs text-danger">{state.error}</p>}
          <Button type="submit" disabled={state.connecting} className="w-full">
            {state.connecting ? "Connecting…" : "Connect"}
          </Button>
        </form>
      </div>
    )
  }

  return (
    <>
      <NoticeSubscription />
      {children}
    </>
  )
}
