// Shared boat numbers. No meshes: the server and the browser both import this.

export const SPEED = { ferry: 6, cruise: 6, passenger: 9, cargo: 7.5, sail: 5, yacht: 11, speed: 19, fishing: 5, tug: 7.5, police: 31 };
export const POINTS = { ferry: 1500, cruise: 6000, passenger: 900, cargo: 2500, sail: 400, yacht: 1200, speed: 300, fishing: 350, tug: 800, police: 2000 };
export const DIMS = { ferry: [62, 15], cruise: [250, 32], passenger: [24, 7], cargo: [110, 18], sail: [12, 4], yacht: [24, 6], speed: [7, 2.6], fishing: [14, 4.5], tug: [28, 9], police: [11, 3.4] };
export const LABELS = { ferry: 'Ferry', cruise: 'Cruise ship', passenger: 'Excursion boat', cargo: 'Cargo', sail: 'Sailboat', yacht: 'Yacht', speed: 'Rent-a-boat', fishing: 'Fishing boat', tug: 'Tug', police: 'POLICE' };

export const SIM_NAMES = {
  yacht: ['M/Y Lazy Oligarch', 'M/Y Porto Dreams', 'M/Y Kešovina', 'M/Y Bez Brige', 'M/Y Tivat Tax Haven'],
  speed: ['Rent-a-boat Mićo', 'Blue Cave Express', 'Turbo Đorđe', 'Gliser 3000'],
  sail: ['S/Y Bura', 'S/Y Jugo', 'S/Y Maestral', 'S/Y Lagano'],
  fishing: ['Ribar Pero', 'Sveti Nikola', 'Lignja'],
  passenger: ['Perast Tours', 'Blue Cave Tour', 'Gospa od Škrpjela Shuttle'],
  tug: ['Tug Lovćen'],
  cargo: ['MV Bijela Shipyard'],
  cruise: ['MSC Overbooked', 'Kotor Crowd Delivery'],
};
export const SIM_MIX = [['yacht', 3], ['speed', 3], ['sail', 3], ['fishing', 2], ['passenger', 2], ['tug', 0.6], ['cargo', 0.4], ['cruise', 0.4]];

export const FLAVOUR = {
  ferry: 'Kamenari–Lepetane line suspended. Tivat commuters weep.',
  cruise: 'Kotor cruise schedule: cancelled. The Old Town breathes again.',
  yacht: 'Somebody in Porto Montenegro is calling a lawyer.',
  sail: 'One less boat in the regatta.',
  speed: 'Rent-a-boat deposit: forfeited.',
  fishing: "Tonight's fresh fish special is off the menu.",
  cargo: 'Supply chain: disrupted.',
  passenger: 'Blue Cave tour cancelled. Refunds unlikely.',
  tug: 'Who tugs the tugs now?',
  police: 'The harbour police are NOT amused.',
};

export function typeLabel(kind) {
  return LABELS[kind] || kind;
}

export function classify(v) {
  const t = v.shipType || 0,
    L = v.len || 0,
    name = (v.name || '').toUpperCase();
  if (/FERRY|TRAJEKT|KAMENARI|LEPETANE/.test(name)) return 'ferry';
  if (t === 55) return 'police';
  if (t >= 60 && t < 70) return L > 150 ? 'cruise' : L >= 40 && L <= 95 ? 'ferry' : 'passenger';
  if (t >= 70 && t < 90) return 'cargo';
  if (t === 36) return 'sail';
  if (t === 37) return L > 14 ? 'yacht' : 'speed';
  if (t === 30) return 'fishing';
  if (t === 31 || t === 32 || t === 52) return 'tug';
  if (L > 150) return 'cruise';
  if (L > 60) return 'cargo';
  if (L > 0 && L < 9) return 'speed';
  return 'yacht';
}

// Direct hits needed to sink a hull, from its length in metres.
// Health is stored in thirds so a graze is exactly 2/3 of a direct hit.
export function hitsForLength(len) {
  if (len < 15) return 1;
  if (len <= 50) return 2;
  if (len < 100) return 3;
  if (len <= 200) return 4;
  return 5;
}

export function pointsFor(kind, len) {
  const base = (DIMS[kind] || DIMS.yacht)[0];
  return Math.round((POINTS[kind] || 500) * (0.75 + 0.25 * (len / base)));
}

// Deck height the rocket homing aims at. Matches makeBoatMesh's `top` without building a mesh.
export function topFor(kind, len) {
  switch (kind) {
    case 'ferry':
      return 8.8;
    case 'cruise':
      return 37;
    case 'cargo':
      return 15;
    case 'sail':
      return 0.8 + len * 1.35;
    case 'police':
      return 3.7;
    case 'speed':
      return 2.2;
    case 'fishing':
      return 1.1 + len * 0.5;
    case 'tug':
      return 7.5;
    case 'passenger':
      return 3.8;
    default:
      return 4.9;
  }
}

export function hpBars(hp, maxHp) {
  if (hp <= 0 || !maxHp) return 0;
  return Math.ceil((hp * 5) / maxHp);
}

export function hpColor(hp, maxHp) {
  const p = maxHp ? hp / maxHp : 0;
  if (p < 0.21) return '#ef4444';
  if (p < 0.5) return '#f97316';
  return '#4ade80';
}
