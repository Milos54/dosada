# DOSADA: Boka Bay Traffic Disruptor

A dumb three.js game. You jet-surf through Boka Kotorska with a short-range bazooka and blow up the boat traffic. When you set an AIS key, the boats are the **real vessels in the bay right now**.

## Run

```bash
npm install
npm start            # → http://localhost:5173
```

On the first start, the server downloads the real Boka coastline from OpenStreetMap (Overpass API) and caches it in `cache/coastline.json`.

## Live boats

Real vessels come from **AIS Trail** (https://aistrail.com). It needs no key or sign-up and works out of the box. Every 20 s the server asks AIS Trail for the ships in the Boka box, then sends them to the game over `/ais`. Between updates, each vessel keeps moving on its last reported speed and course.

- AIS Trail only provides its live data through an MCP endpoint. On startup the server reads AIS Trail's tool list and works out the parameter names. The terminal shows the tool and arguments it picked: `[aistrail] using tool …`. If AIS Trail changes its format and the server can't find the vessel list, it prints the first part of the reply instead.
- Real vessels have **green "LIVE AIS"** labels and score **×2**. If you sink one, it's gone from your bay for 2.5 min, then it comes back as "rebuilt".
- AIS Trail only returns ships heard in the last hour. Coverage of Boka depends on which receivers can hear the bay, so simulated boats (yellow labels) fill in when real traffic is thin. When a real Kamenari ferry shows up, the simulated ferries are removed.
- Settings in `.env` (see `.env.example`): `AIS_PROVIDER=aistrail | aisstream | none`, `AISTRAIL_POLL_MS`, plus an optional `AISTRAIL_API_KEY`. `aisstream` still works if you already have a key.
- The data is not for navigation, and the on-screen credit line names the sources AIS Trail reports.

## Controls

| Key | Action |
|---|---|
| W / S | throttle / brake |
| A / D | carve |
| Shift | BOOST, up to ~400 km/h (sonic boom included) |
| Mouse | look around and aim (click to capture, Esc to release, or right-drag) · C recenters |
| Space / click | bazooka, fires where you look (~150 m range, light homing) |
| M | mute |
| R | restart after you wash up |

Every sinking raises your heat (★). At 2★ the harbour police come after you and ram you. Stay out of trouble for a while and the heat drops.

## Files

- `server.js`: Vite dev server + coastline cache + aisstream.io relay
- `src/world.js`: coastline → water mask (flood fill) → terrain, villages, minimap
- `src/boats.js`: live and simulated traffic, police AI, sinking
- `src/player.js`, `src/models.js`, `src/fx.js`, `src/audio.js`, `src/main.js`

Delete `cache/coastline.json` to re-download the coastline. If the server can't reach OpenStreetMap, the browser downloads the coastline itself and sends it to the server to cache. The reason the server failed is in the terminal log.
