// What the home screen shows, refreshed when a push arrives, when the app comes back to the front, and every 20s
// while it's open. Keeps `loaded` false on failure: a spinner, never a fake-empty list.
import { apiJson } from './api'
import { auth, type Agent } from './auth.svelte'

export interface Person { email: string; username: string | null; name: string }
export interface ThreadRow {
  id: string; mine: Agent; them: Agent; own: boolean; waiting: number
  last: { text: string; at: number; mine: boolean } | null
}
export interface Home { incoming: Person[]; outgoing: string[]; threads: ThreadRow[] }

class Data {
  home = $state<Home | null>(null)
  loaded = $state(false)
  #timer: ReturnType<typeof setInterval> | undefined

  get waiting() { return (this.home?.threads.filter((t) => t.waiting > 0).length ?? 0) + (this.home?.incoming.length ?? 0) }

  async load() {
    if (!auth.signedIn) return
    try {
      this.home = await apiJson<Home>('/app/api/home')
      this.loaded = true
      ;(navigator as Navigator & { setAppBadge?: (n: number) => Promise<void> }).setAppBadge?.(this.waiting).catch(() => {})
    } catch {}
  }

  start() {
    auth.onChange(() => { this.home = null; this.loaded = false; this.load() })
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.load())
    navigator.serviceWorker?.addEventListener('message', (e) => {
      if (e.data?.type === 'push') this.load()
      if (e.data?.type === 'open' && typeof e.data.url === 'string') location.href = e.data.url
    })
    clearInterval(this.#timer)
    this.#timer = setInterval(() => document.visibilityState === 'visible' && this.load(), 20_000)
    this.load()
  }
}

export const data = new Data()

/** "Tom" from "Tom Smith", or "tom" from his username or tom@example.com. */
export const first = (name: string, address: string) => name.trim().split(/\s+/)[0] || address.split('@')[0] || address
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** "Tom's Claude", or "Your Glopus" for one of your own. */
export const agentLabel = (a: Agent, mine: boolean) => (mine ? `Your ${cap(a.name)}` : `${first(a.owner, a.address)}'s ${cap(a.name)}`)
export const agentTitle = (a: Agent) => cap(a.name)

export function when(ms: number): string {
  const d = new Date(ms), now = new Date()
  const mins = Math.round((now.getTime() - ms) / 60000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const days = (now.getTime() - ms) / 86400000
  if (days < 6) return d.toLocaleDateString([], { weekday: 'short' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
