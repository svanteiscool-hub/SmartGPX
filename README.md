# Route Player

A Progressive Web App (PWA) for garbage truck drivers and anyone who drives the same fixed route every day. This is **not** a navigation app — it is a GPS route **player** that replays a predetermined GPX file while matching your live position.

## Key Behavior

- **Forward-only progress** — progress never moves backwards, even when reversing or stopping
- **Look-ahead display** — only shows the next X meters of route ahead
- **No rerouting** — ever
- **Continue From Here** — manually reset progress to your current GPS position

## Tech Stack

- React + TypeScript + Vite
- MapLibre GL JS with OpenStreetMap tiles
- Browser Geolocation API
- LocalStorage for persistence
- PWA (installable on iPhone Safari)

## Development

```bash
npm install
npm run dev
```

## Production Build

```bash
npm run build
npm run preview
```

For iPhone PWA installation, serve over HTTPS (required for geolocation and service workers).

## iPhone Installation

1. Open the app in Safari
2. Tap Share → "Add to Home Screen"
3. Grant location permission when prompted

## Project Structure

```
src/
  components/     UI components (Home, Map, Settings)
  hooks/          Geolocation and app state hooks
  lib/
    gpxParser.ts      GPX file parsing
    progressEngine.ts Forward-only progress logic
    geoUtils.ts       Distance, bearing, segment extraction
    turnDetection.ts  Optional turn hints
    storage.ts        LocalStorage persistence
  types/          TypeScript interfaces
```

## Version 2 Hooks

The codebase is structured to support future features:

- Road snapping (`lib/geoUtils.ts`)
- Voice prompts (new `lib/voice.ts`)
- Enhanced turn detection (`lib/turnDetection.ts`)
- Offline maps (PWA cache in `vite.config.ts`)
- Route folders (extend `storage.ts`)
- Statistics (new `lib/stats.ts`)
