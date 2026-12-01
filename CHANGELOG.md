# TRACE PWA 0.3

- Added full map bearing: two-finger twist, bearing slider, north reset, bearing persistence.
- Added hybrid layer: Esri World Imagery plus Esri place/boundary labels.
- Extended map zoom ceiling to level 23; aligned the satellite and hybrid overlay tile ceilings with available Esri tile levels.
- Added explicit place search through Nominatim, throttling and local result cache; no autocomplete.
- Added PNG map snapshot preview/share/download with CORS-aware rendering and a visible fallback for blocked tile capture.
- Added saved map views (center, zoom, bearing, layer), quick coordinate copy, scale bar, distance/area measuring mode.
- Manual route drawing remains independent of GPS; manual route vertices are all exposed for editing.
- JSON backup now includes saved map views as well as routes, pins and photos.
- Kept IndexedDB database name and schema unchanged (`trace-local-db`, version 1) to preserve v0.1/v0.2 records in the same Safari profile.
- Updated service worker cache namespace to `trace-shell-v3` and added `update-v0.3.html` to switch an existing v0.2 installation without clearing local data.
- Documented Esri legacy label-layer retirement on 31 Dec 2029 and the limits of offline tile loading.
