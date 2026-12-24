// Signing in to the app. Same Google sign-in as connecting an agent (login.finereli.com), but the code goes to
// Mesh's own server, which opens the person's key and keeps it in a session behind an HttpOnly cookie. So there is
// no token here: the cookie rides along with every /app/api request, and a 401 means signed out.
//
// Sign-in opens the login service (by way of /app/api/start) in a popup that ends back on /app/?finereli_code=...; once the popup is
// same-origin again we read the code and close it. Popup blocked: a full redirect that comes back the same way.

export interface Agent { name: string; about: string; address: string; owner: string; seen_at: number | null }
export interface Me { email: string; username: string | null; host: string; name: string; agents: Agent[]; push: boolean }

const POPUP = 'mesh-login'
const PARAM = 'finereli_code'
const SIGNED_OUT = 'mesh.signedOut.v1'

class Auth {
  me = $state<Me | null>(null)
  // 'checking' until the first /me answers, so the app doesn't flash the sign-in screen at a signed-in person.
  status = $state<'checking' | 'in' | 'out'>('checking')
  error = $state('')
  #listeners: Array<() => void> = []

  get signedIn() { return this.status === 'in' }
  get token(): string | undefined { return undefined }
  onChange(fn: () => void) { this.#listeners.push(fn) }

  async init() {
    const url = new URL(location.href)
    const code = url.searchParams.get(PARAM)
    // Inside our own popup the opener takes the code.
    if (code && window.name === POPUP && window.opener) return
    if (code || url.searchParams.has('finereli_error')) {
      url.searchParams.delete(PARAM)
      url.searchParams.delete('finereli_error')
      history.replaceState(history.state, '', url.toString())
    }
    if (code) return this.#redeem(code)
    await this.refresh()
  }

  async refresh() {
    const res = await fetch('/app/api/me').catch(() => null)
    if (!res) { if (this.status === 'checking') this.status = this.me ? 'in' : 'out'; return } // offline
    if (res.status === 401) return this.#set(null)
    if (res.ok) this.#set((await res.json()) as Me)
  }

  signIn() {
    this.error = ''
    // The server knows the login service and sends us there, returning to `back`.
    const start = (back: string) => {
      const u = new URL('/app/api/start', location.origin)
      u.searchParams.set('back', back)
      try { if (localStorage.getItem(SIGNED_OUT)) u.searchParams.set('choose', '1') } catch {}
      return u.toString()
    }
    const w = 460, h = 600
    const popup = window.open(start('/app/'), POPUP, `width=${w},height=${h},left=${(screen.width - w) / 2},top=${(screen.height - h) / 2}`)
    if (!popup) { location.href = start(location.pathname + location.search + location.hash); return }
    const timer = setInterval(async () => {
      if (popup.closed) { clearInterval(timer); return }
      let href: string
      try { href = popup.location.href } catch { return } // still on Google or the login service
      const u = new URL(href)
      if (u.origin !== location.origin) return
      const code = u.searchParams.get(PARAM)
      if (!code && !u.searchParams.has('finereli_error')) return
      clearInterval(timer)
      popup.close()
      if (code) await this.#redeem(code)
    }, 200)
  }

  async signOut() {
    await fetch('/app/api/signout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {})
    try { localStorage.setItem(SIGNED_OUT, '1') } catch {}
    this.#set(null)
  }

  /** Deletes the account for good, then signs out here. Throws if the server didn't. */
  async deleteAccount() {
    const res = await fetch('/app/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"confirm":true}' }).catch(() => null)
    if (!res) throw new Error('No connection. Nothing was deleted.')
    if (!res.ok) throw new Error('That didn\'t work. Try again.')
    try { localStorage.setItem(SIGNED_OUT, '1') } catch {}
    this.#set(null)
  }

  handleUnauthorized() { if (this.status === 'in') this.#set(null) }

  async #redeem(code: string) {
    const res = await fetch('/app/api/signin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null)
    if (!res) { this.error = 'No connection. Try again.'; this.status = 'out'; return }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { this.error = data.error || 'Sign-in failed. Try again.'; this.status = 'out'; return }
    try { localStorage.removeItem(SIGNED_OUT) } catch {}
    this.#set(data as Me)
  }

  #set(me: Me | null) {
    const changed = (this.me?.email ?? null) !== (me?.email ?? null)
    this.me = me
    this.status = me ? 'in' : 'out'
    if (changed) for (const fn of this.#listeners) fn()
  }
}

export const auth = new Auth()
