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
| E | Smuggler Run: steal the boat you're alongside, or bail out of it |
| F | fishing net at another surfer (~100 m, light homing). Slows them for 4 s, no boost. 30 s cooldown |
| M | mute |
| R | restart after you wash up |

## Modes

The server runs one mode for everyone in the bay, picked with `GAME_MODE` in `.env`.

- **Bounty** (default): everyone is shown the same target boat and where it is, e.g. "M/Y Bez Brige (Yacht) in Igalo". The first surfer to sink it gets a goal point, then a new target is named. If the target leaves AIS coverage, a new one is picked with no point given. Goal points are kept when you wash up and respawn.
- **Smuggler Run** (`GAME_MODE=smuggler`): one player is the smuggler, everyone else is police. Needs 2+ players; the smuggler role rotates each round.
  - The smuggler starts at sea outside the bay and wins by reaching Kotor port (the gold beacon). He is faster than the police on the jet surf but burns fuel. **E** next to a civilian boat steals it: he drives it (slowly), the police see it as ordinary traffic, and the tank is refilled. **E** again bails out onto the surf. Firing, getting netted or getting rammed blows his cover for 10 s. His bazooka only hurts police, one shot every 6 s. He doesn't heal.
  - Police have nets (**F**) and no bazooka. Ramming the smuggler hurts him, three times as much while he's netted. Police rams hurt civilian boats too: sink one and the police lose the round. Dead police are back on patrol after 3 s. Police win if the smuggler is sunk or after 12 minutes.
  - Each round won is a point on the scoreboard. Tuning numbers are in `SMUGGLER` in `src/sim/step.js` and at the top of `src/sim/smuggler.js`.
- **Free roam** (`GAME_MODE=free`): no shared target, just disrupt traffic.

Modes live in `src/sim/modes.js`; a new mode is one more entry there.

Every sinking raises your heat (★). At 2★ the harbour police come after you and ram you. Stay out of trouble for a while and the heat drops.

## Files

- `server.js`: Vite dev server + coastline cache + aisstream.io relay
- `src/world.js`: coastline → water mask (flood fill) → terrain, villages, minimap
- `src/boats.js`: live and simulated traffic, police AI, sinking
- `src/player.js`, `src/models.js`, `src/fx.js`, `src/audio.js`, `src/main.js`

Delete `cache/coastline.json` to re-download the coastline. If the server can't reach OpenStreetMap, the browser downloads the coastline itself and sends it to the server to cache. The reason the server failed is in the terminal log.
