// Geographic helpers: lat/lon <-> local metres (x = east, z = south, y = up)
export const BBOX = { south: 42.36, north: 42.54, west: 18.48, east: 18.8 };
export const LAT0 = 42.45;
export const LON0 = 18.64;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KZ = 110540;

export function toWorld(lat, lon) {
  return { x: (lon - LON0) * KX, z: -(lat - LAT0) * KZ };
}
export function toGeo(x, z) {
  return { lat: LAT0 - z / KZ, lon: LON0 + x / KX };
}

export const PLACES = {
  // open-sea points south of the bay entrance, used to flood-fill the water
  seaSeeds: [
    [42.362, 18.5],
    [42.362, 18.58],
  ],
  kamenari: [42.4592, 18.6775],
  lepetane: [42.4527, 18.6848],
  spawn: [42.4545, 18.6745],
};

export const DEG = Math.PI / 180;
export const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
// compass bearing (0 = north, clockwise) from (x1,z1) to (x2,z2)
export const bearing = (x1, z1, x2, z2) => Math.atan2(x2 - x1, -(z2 - z1));
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const rand = (a, b) => a + Math.random() * (b - a);
