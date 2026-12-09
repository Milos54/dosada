# Boat health

Rockets no longer sink a boat on the first touch. Each boat has health based on its length, and the name card shows how much is left.

## Health bar

The bar sits on the name card, on the same line as **simulated**, **LIVE AIS**, or **Harbour police**. It has five segments.

- **Green** while health is 50% or more.
- **Orange** when health drops below 50%.
- **Red** when health drops below 21%.

Empty segments stay visible. Any health still left lights at least one segment. The bar updates as soon as a rocket hits.

## How many hits a boat can take

Strength comes from length. A direct hit in the middle of the hull removes one full hit of health.

| Length | Direct hits to sink |
|---|---|
| under 15 m | 1 |
| 15 m to 50 m | 2 |
| over 50 m and under 100 m | 3 |
| 100 m to 200 m | 4 |
| over 200 m | 5 |

Live AIS boats use the length from the feed. Simulated boats use the size of their type.

## Where the rocket lands

A **direct hit** is any impact in the middle 30% of the boat's length. A hit toward the bow or the stern still counts, and it removes two thirds of a direct hit.

A rocket that splashes in the water, or hits the shore, does not damage a boat. The boat sinks only when its health reaches zero, and only then does it score.
