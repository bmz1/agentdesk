import type { QueryClient } from "@tanstack/react-query"
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router"
import { Compass, Moon, Settings, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useUi } from "@/lib/store"

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout
})

function RootLayout() {
  const theme = useUi((s) => s.theme)
  const toggleTheme = useUi((s) => s.toggleTheme)

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-fg">
      <header className="flex h-12 items-center justify-between border-b border-border bg-bg px-4">
        <div className="flex items-center gap-4">
          <Link to="/" className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Compass className="size-4 text-accent" />
            <span>AgentDesk</span>
          </Link>
          <span className="hidden text-xs text-fg-muted sm:inline">Companion Lens</span>
        </div>
        <div className="flex items-center gap-1">
          <Link to="/settings">
            <Button variant="ghost" size="sm" className="gap-1.5">
              <Settings className="size-3.5" />
              Settings
            </Button>
          </Link>
          <Button variant="ghost" size="icon" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </Button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1480px] flex-1 p-4 md:p-7">
        <Outlet />
      </main>
    </div>
  )
}
