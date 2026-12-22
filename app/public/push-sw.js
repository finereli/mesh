// pwa-kit: push/public/push-sw.js v6
// Imported by the generated service worker: in vite.config's pwaOptions,
//   workbox: { importScripts: ['/push-sw.js'], globIgnores: [..., '**/push-sw.js'] }
// The browser byte-checks imported scripts on every update check, so a change
// here rides the normal update flow. Shows a notification when the server
// pushes one, opens the right screen when it is tapped, and hands a
// browser-replaced subscription to the server.
//
// Payload: { title, body, tag, url, unread }. url is where a tap goes (a
// hash route works); unread sets the app badge. Seam: the badge path below
// (a 72px monochrome glyph, Android's status bar).
//
// Keep `icon`: Android draws a thumbnail on the right of every web
// notification. Without an icon Chrome fills it with a grey letter (tried on
// Stack, Samsung, Nov 2026), so the app icon is the better of the two.

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data.json()
  } catch {
    data = { title: 'Mesh', body: event.data ? event.data.text() : '' }
  }
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(data.title || 'Mesh', {
        body: data.body || '',
        icon: '/app/icons/icon-192.png',
        badge: '/app/icons/badge-72.png',
        tag: data.tag,
        data: { url: data.url || '/app/' },
        vibrate: [200, 100, 200],
      })
      if (typeof data.unread === 'number' && navigator.setAppBadge) navigator.setAppBadge(data.unread).catch(() => {})
      // An open app refreshes its list without being asked.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const w of windows) w.postMessage({ type: 'push' })
    })()
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/app/'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const w of windows) {
        if ('focus' in w) {
          w.postMessage({ type: 'open', url })
          return w.focus()
        }
      }
      return self.clients.openWindow(url)
    })()
  )
})

// The browser can replace a subscription on its own. Hand the new one to the
// server, which accepts it in place of the old one it already knows. The app
// also re-registers on every launch, so this only closes the gap until then.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription
      let sub = event.newSubscription
      if (!sub && old) sub = await self.registration.pushManager.subscribe(old.options)
      if (!sub || !old) return
      await fetch('/app/api/push/renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old: old.endpoint, sub: sub.toJSON() }),
      })
    })().catch(() => {})
  )
})
