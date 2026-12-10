// Named spots around Boka, used to say where a boat is ("in Igalo", "off Perast").
// Coordinates are approximate town centres; we only ever ask "which is nearest".
import { toWorld } from '../geo.js';

const RAW = [
  ['Igalo', 42.4567, 18.512],
  ['Herceg Novi', 42.4531, 18.5375],
  ['Meljine', 42.456, 18.56],
  ['Zelenika', 42.451, 18.577],
  ['Kumbor', 42.4385, 18.593],
  ['Đenovići', 42.4335, 18.61],
  ['Baošići', 42.442, 18.625],
  ['Bijela', 42.453, 18.655],
  ['Kamenari', 42.4592, 18.6775],
  ['Lepetane', 42.4527, 18.6848],
  ['Kostanjica', 42.4867, 18.6597],
  ['Morinj', 42.4925, 18.648],
  ['Risan', 42.515, 18.695],
  ['Strp', 42.501, 18.713],
  ['Perast', 42.4865, 18.6985],
  ['Verige', 42.472, 18.688],
  ['Stoliv', 42.472, 18.716],
  ['Prčanj', 42.459, 18.742],
  ['Orahovac', 42.487, 18.756],
  ['Dobrota', 42.445, 18.765],
  ['Kotor', 42.4247, 18.7712],
  ['Muo', 42.431, 18.757],
  ['Donja Lastva', 42.444, 18.688],
  ['Tivat', 42.435, 18.696],
  ['Krtole', 42.401, 18.684],
  ['Krašići', 42.407, 18.645],
  ['Rose', 42.427, 18.565],
  ['Žanjice', 42.399, 18.566],
  ['Mamula', 42.395, 18.559],
];

export const PLACE_LIST = RAW.map(([name, lat, lon]) => ({ name, ...toWorld(lat, lon) }));

/** "in Igalo" when close, "off Perast" further out, "out at sea" past the last town. */
export function placeOf(x, z) {
  let best = null,
    bd = Infinity;
  for (const p of PLACE_LIST) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  if (!best || bd > 4500) return 'out at sea';
  return (bd < 1500 ? 'in ' : 'off ') + best.name;
}
