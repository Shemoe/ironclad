// ─────────────────────────────────────────────────────────────────────────────
// firebase-messaging-sw.js
// Place this file in your project ROOT (same folder as ironclad_fitness.html)
// Deploy alongside your site: firebase deploy
//
// 🔧 REPLACE the firebaseConfig values with your real project config
//    Firebase Console → Project Settings → Your Apps → SDK setup & config
// ─────────────────────────────────────────────────────────────────────────────

importScripts('https://www.gstatic.com/firebasejs/12.14.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/12.14.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey:            "YOUR_API_KEY",             // 🔧 replace
  authDomain:        "YOUR_PROJECT_ID.firebaseapp.com",
  projectId:         "YOUR_PROJECT_ID",           // 🔧 replace
  storageBucket:     "YOUR_PROJECT_ID.appspot.com",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",  // 🔧 replace
  appId:             "YOUR_APP_ID",               // 🔧 replace
});

const messaging = firebase.messaging();

// ── Handle background messages ────────────────────────────────────────────────
// Fires when the site is closed or in the background
messaging.onBackgroundMessage((payload) => {
  console.log('[SW] Background message received:', payload);

  const { title, body, icon } = payload.notification || {};

  self.registration.showNotification(title || 'IronClad Fitness', {
    body:    body  || 'You have a new update.',
    icon:    icon  || '/icon-192.png', // optional: add a 192x192 app icon
    badge:   '/icon-96.png',           // optional: small monochrome badge icon
    tag:     'ironclad-notification',  // replaces duplicate notifications
    data:    payload.data || {},
    actions: [
      { action: 'open',    title: 'Open App' },
      { action: 'dismiss', title: 'Dismiss'  },
    ],
  });
});

// ── Handle notification click ─────────────────────────────────────────────────
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'dismiss') return;

  // Focus existing tab or open a new one
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow('/');
      }
    })
  );
});
