# TRACE PWA 0.6

- Replaced two separate GPS start/stop controls with one explicit stateful toggle button.
- Removed zoom +/- buttons and all zoom/rotation sliders; pinch, double-tap and two-finger rotate remain.
- Simplified the header and removed the duplicated My Data button.
- Refined iPhone-style hierarchy, spacing and restrained Liquid Glass surfaces.
- Reduced visual jitter from tiled layers by removing unnecessary tile transform hints and tuning Leaflet inertia/zoom behavior.
- Improved geolocation fallback and clear error feedback.
- Faster Photon autocomplete (220 ms debounce), immediate local-pin suggestions and cached remote results.
- Increased route snapping tolerance for new user pins to 84 screen pixels.
- Replaced the app icon with a minimal folded-map/route symbol.
- Preserved IndexedDB database name/version and stores for existing route/pin data.
