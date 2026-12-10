# Wish list

Ideas we want but haven't built yet. Newest at the bottom.

## Rooms

Right now the server runs one shared bay for everyone (8 players max), and the game mode is fixed at startup by `GAME_MODE` in `.env`. Changing modes means restarting the server, and two groups can't play different modes at the same time.

Rooms would fix that: each room is its own game with its own players, boats, and mode.

- **Start screen:** under the name field, a list of open rooms showing mode, player count, and state (e.g. "Smuggler Run · 3/8 · round 2"). A **Create room** button with a mode picker. Each room has a shareable link (`?room=k7q2`) so friends can join straight into it.
- **Server:** a map of rooms, each one a `createGame(...)` with its own players, fleet, rockets, nets, and mode. One tick loop runs them all. A room is removed after it has been empty for about a minute. Clients connect to `/game?room=<id>`, and `GET /api/rooms` feeds the list on the start screen.
- **Switching modes:** the room's host can change the mode between rounds, so a group can stay together and try another mode.
- **Refactor first:** each game builds the water mask itself in `setWays`. The mask is large (1753×1327) and the same for every room, so build it once and pass it in. Live AIS is already shared; each room's fleet applies it on its own.
- `GAME_MODE` would become the default mode for new rooms.

Rejected alternative: a mode vote inside the one shared bay. It's cheaper, but it still allows only one mode at a time and can't keep a group of friends together.
