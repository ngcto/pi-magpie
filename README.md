# Magpie for Pi

Fetch Magpie's live model catalog, preserve its native protocol metadata without adding bare compatibility aliases, and keep a private last-good cache under `~/.cache/mausbot-magpie`. The extension checks the cache on startup and refreshes stale data every five minutes while a session is active. It does not set a default model or run a separate sync service.

## Setup

Run `npm ci --omit=peer --ignore-scripts` in this checkout. Set `MAGPIE_GW_URL` to your HTTPS gateway and provide `MAGPIE_API_KEY` in the engine's environment. The key must be allowed to call Magpie's native config generator. Do not put the key in the repository.

Tested with Pi 1.7.0. Load `pi.mjs` explicitly with `pi -e /absolute/path/to/pi.mjs`, or symlink it as `extensions/magpie.js` in the Pi agent directory used by your engine. MausBot runs Pi in an isolated agent directory, so a global extension is not enough. Back up and remove a conflicting static `providers.magpie` entry if you want retired models to disappear. Gemini models use Chat Completions in Pi, matching Magpie's built-in integration.

MausBot's picker is separate from the engine catalog. Use its refresh control to see updates in an already-open picker.

Run `npm test` to check cache expiry, offline fallback, and credential isolation.
