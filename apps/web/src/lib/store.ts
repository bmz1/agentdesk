import { create } from "zustand"

export type Theme = "light" | "dark"

export interface ReviewComment {
  readonly id: string
  readonly path: string
  readonly side: "old" | "new"
  readonly line: number
  readonly code: string
  readonly text: string
}

interface UiState {
  readonly theme: Theme
  readonly setTheme: (theme: Theme) => void
  readonly toggleTheme: () => void
}

const initialTheme = (): Theme => {
  const saved = localStorage.getItem("agentdesk.theme")
  if (saved === "light" || saved === "dark") return saved
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

const applyTheme = (theme: Theme) => {
  document.documentElement.classList.toggle("dark", theme === "dark")
  localStorage.setItem("agentdesk.theme", theme)
}

const startTheme = initialTheme()
applyTheme(startTheme)

export const useUi = create<UiState>((set) => ({
  theme: startTheme,
  setTheme: (theme) => {
    applyTheme(theme)
    set({ theme })
  },
  toggleTheme: () =>
    set((s) => {
      const next: Theme = s.theme === "dark" ? "light" : "dark"
      applyTheme(next)
      return { theme: next }
    })
}))
