// Web Push handlers, imported into the Workbox service worker (vite.config.ts → importScripts).
// The push server sends JSON: { title, body, tag, url } — url is a path inside the app scope.

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    // A malformed message still must show something: iOS revokes push for silent pushes.
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'My Subscriptions'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      icon: new URL('icons/icon-192.png', self.registration.scope).href,
      data: { url: typeof data.url === 'string' ? data.url : '' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = (event.notification.data && event.notification.data.url) || ''
  const target = new URL(path, self.registration.scope).href
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((w) => w.url.startsWith(self.registration.scope))
      if (!open) return self.clients.openWindow(target)
      // Coming to the front runs the app-open check (attendance questions) by itself;
      // only a link to a specific screen needs a navigation.
      const focused = await open.focus()
      if (path && 'navigate' in focused) await focused.navigate(target)
      return focused
    })(),
  )
})
