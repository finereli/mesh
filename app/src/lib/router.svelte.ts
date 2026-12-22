import { Router } from '$shared/lib/router.svelte'

export type Route = { view: 'home' } | { view: 'thread'; id: string } | { view: 'people' } | { view: 'settings' }

export const router = new Router<Route>({
  home: '/',
  parse(path) {
    const t = path.match(/^\/t\/([\w-]+)$/)
    if (t) return { view: 'thread', id: t[1]! }
    if (path === '/people') return { view: 'people' }
    if (path === '/settings') return { view: 'settings' }
    return { view: 'home' }
  },
})
