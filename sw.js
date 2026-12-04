/* Cache the static shell only. Supabase requests always go to the network. */
const CACHE = 'north-pole-shell-v8';
const shell = ['./','./index.html','./style.css','./app.js','./art/village.webp','./art/icon-192.png'];
const resources = new Set(shell.map(path=>new URL(path,self.registration.scope).href));
self.addEventListener('install', event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(shell)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate', event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('north-pole-shell-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET'||!resources.has(event.request.url)) return;
  event.respondWith(fetch(event.request).catch(()=>caches.match(event.request)));
});
