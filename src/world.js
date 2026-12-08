// Builds Boka Bay from the real OSM coastline:
// coastline lines -> raster -> flood-fill from the open sea = water mask
// water mask -> distance fields -> terrain heights (mountains rising from the shore) + villages
import * as THREE from 'three';
import { BBOX, toWorld, PLACES, clamp } from './geo.js';
import { fbm } from './noise.js';

export const CELL = 15; // metres per mask cell
const MARGIN = 3500; // terrain drawn beyond the playable box
const MESH_STEP = 60;

export function buildWorld(ways) {
  const nw = toWorld(BBOX.north, BBOX.west);
  const se = toWorld(BBOX.south, BBOX.east);
  const xmin = nw.x,
    zmin = nw.z;
  const W = se.x - xmin,
    H = se.z - zmin;
  const cols = Math.ceil(W / CELL),
    rows = Math.ceil(H / CELL),
    n = cols * rows;
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const toPx = (lat, lon) => {
    const p = toWorld(lat, lon);
    return [(p.x - xmin) / CELL, (p.z - zmin) / CELL];
  };

  let water = null;
  let source = 'osm';
  if (ways && ways.length) {
    water = maskFromCoastline(ctx, ways, cols, rows, toPx);
    let c = 0;
    for (let i = 0; i < n; i++) c += water[i];
    const frac = c / n;
    if (frac < 0.03 || frac > 0.8) {
      console.warn('coastline mask looks wrong (water fraction ' + frac.toFixed(2) + '), using fallback');
      water = null;
    }
  }
  if (!water) {
    water = fallbackMask(ctx, cols, rows, toPx);
    source = 'fallback';
  }

  // distance fields (in cells)
  const landDist = chamfer(water, cols, rows); // for land cells: distance to water
  const notWater = new Uint8Array(n);
  for (let i = 0; i < n; i++) notWater[i] = water[i] ? 0 : 1;
  const waterDist = chamfer(notWater, cols, rows); // for water cells: distance to land

  const cellOf = (x, z) => {
    const i = Math.floor((x - xmin) / CELL),
      j = Math.floor((z - zmin) / CELL);
    if (i < 0 || j < 0 || i >= cols || j >= rows) return -1;
    return j * cols + i;
  };
  const cellClamped = (x, z) => {
    const i = clamp(Math.floor((x - xmin) / CELL), 0, cols - 1);
    const j = clamp(Math.floor((z - zmin) / CELL), 0, rows - 1);
    return j * cols + i;
  };

  function heightAt(x, z) {
    const k = cellClamped(x, z);
    if (water[k]) return -6 - Math.min(35, waterDist[k] * CELL * 0.08);
    const d = landDist[k] * CELL;
    const big = fbm(x * 0.00021 + 3.1, z * 0.00021 - 7.7, 4);
    const maxH = 160 + 1250 * Math.max(0, big - 0.25);
    const rise = 1 - Math.exp(-Math.pow(d / 900, 1.3));
    const detail = fbm(x * 0.0017, z * 0.0017, 3) - 0.5;
    return 2.5 + maxH * rise + detail * 140 * Math.min(1, d / 300);
  }

  const api = {
    source,
    xmin,
    zmin,
    W,
    H,
    cols,
    rows,
    CELL,
    water,
    heightAt,
    isWater(x, z) {
      const k = cellOf(x, z);
      return k >= 0 && water[k] === 1;
    },
    waterDist(x, z) {
      const k = cellOf(x, z);
      return k >= 0 && water[k] ? waterDist[k] * CELL : 0;
    },
    nearestWater(x, z, minDist = 20, maxCells = 120) {
      const ci = Math.floor((x - xmin) / CELL),
        cj = Math.floor((z - zmin) / CELL);
      for (let r = 0; r <= maxCells; r++) {
        let best = null,
          bd = Infinity;
        for (let dj = -r; dj <= r; dj++)
          for (let di = -r; di <= r; di++) {
            if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
            const i = ci + di,
              j = cj + dj;
            if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
            const k = j * cols + i;
            if (water[k] && waterDist[k] * CELL >= minDist) {
              const d = di * di + dj * dj;
              if (d < bd) {
                bd = d;
                best = { x: xmin + (i + 0.5) * CELL, z: zmin + (j + 0.5) * CELL };
              }
            }
          }
        if (best) return best;
      }
      return null;
    },
    randomWaterPoint(minDist = 60, cx = null, cz = null, rMin = 0, rMax = Infinity) {
      for (let t = 0; t < 3000; t++) {
        let x, z;
        if (cx !== null) {
          const a = Math.random() * Math.PI * 2;
          const r = rMin + Math.random() * (Math.min(rMax, 20000) - rMin);
          x = cx + Math.sin(a) * r;
          z = cz + Math.cos(a) * r;
        } else {
          x = xmin + Math.random() * W;
          z = zmin + Math.random() * H;
        }
        if (api.waterDist(x, z) >= minDist) return { x, z };
      }
      return api.randomWaterPoint(minDist);
    },
  };

  api.terrain = buildTerrainMesh(api);
  api.houses = buildHouses(api, landDist, water);
  api.mapCanvas = buildMapCanvas(api, landDist);
  return api;
}

// ---------------------------------------------------------------------------
function maskFromCoastline(ctx, ways, cols, rows, toPx) {
  const n = cols * rows;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cols, rows);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const way of ways) {
    ctx.beginPath();
    for (let k = 0; k < way.length; k++) {
      const [px, py] = toPx(way[k][1], way[k][0]);
      if (k) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.stroke();
  }
  const img = ctx.getImageData(0, 0, cols, rows).data;
  const barrier = new Uint8Array(n);
  for (let i = 0; i < n; i++) barrier[i] = img[i * 4] > 50 ? 1 : 0;
  const water = new Uint8Array(n);
  const stack = new Int32Array(n);
  for (const [lat, lon] of PLACES.seaSeeds) {
    const [px, py] = toPx(lat, lon);
    const s = Math.floor(py) * cols + Math.floor(px);
    if (s < 0 || s >= n || barrier[s] || water[s]) continue;
    let sp = 0;
    stack[sp++] = s;
    water[s] = 1;
    while (sp) {
      const i = stack[--sp];
      const x = i % cols;
      if (x > 0 && !water[i - 1] && !barrier[i - 1]) (water[i - 1] = 1), (stack[sp++] = i - 1);
      if (x < cols - 1 && !water[i + 1] && !barrier[i + 1]) (water[i + 1] = 1), (stack[sp++] = i + 1);
      if (i >= cols && !water[i - cols] && !barrier[i - cols]) (water[i - cols] = 1), (stack[sp++] = i - cols);
      if (i < n - cols && !water[i + cols] && !barrier[i + cols]) (water[i + cols] = 1), (stack[sp++] = i + cols);
    }
  }
  return water;
}

// Rough hand-drawn Boka shape, only used if the coastline download fails.
function fallbackMask(ctx, cols, rows, toPx) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cols, rows);
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#fff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = (pts, w) => {
    ctx.lineWidth = w / CELL;
    ctx.beginPath();
    pts.forEach(([la, lo], k) => {
      const [x, y] = toPx(la, lo);
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
  };
  // open sea
  const a = toPx(42.385, 18.4),
    b = toPx(42.3, 18.66);
  ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
  line([[42.38, 18.55], [42.415, 18.555], [42.437, 18.575], [42.44, 18.6], [42.433, 18.615]], 2200);
  line([[42.433, 18.615], [42.425, 18.64]], 650);
  line([[42.425, 18.64], [42.415, 18.67], [42.43, 18.69], [42.448, 18.685]], 3000);
  line([[42.448, 18.685], [42.458, 18.68]], 380);
  line([[42.458, 18.68], [42.475, 18.685], [42.49, 18.7], [42.51, 18.695]], 1600);
  line([[42.485, 18.71], [42.475, 18.74], [42.455, 18.755], [42.432, 18.765]], 1300);
  const img = ctx.getImageData(0, 0, cols, rows).data;
  const water = new Uint8Array(cols * rows);
  for (let i = 0; i < water.length; i++) water[i] = img[i * 4] > 127 ? 1 : 0;
  return water;
}

// two-pass chamfer distance: distance (cells) from each cell to the nearest cell where src=1
function chamfer(src, cols, rows) {
  const n = cols * rows;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = src[i] ? 0 : 1e9;
  const D = 1.4142;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      let v = d[i];
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - cols] + 1);
        if (x > 0) v = Math.min(v, d[i - cols - 1] + D);
        if (x < cols - 1) v = Math.min(v, d[i - cols + 1] + D);
      }
      d[i] = v;
    }
  for (let y = rows - 1; y >= 0; y--)
    for (let x = cols - 1; x >= 0; x--) {
      const i = y * cols + x;
      let v = d[i];
      if (v === 0) continue;
      if (x < cols - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < rows - 1) {
        v = Math.min(v, d[i + cols] + 1);
        if (x < cols - 1) v = Math.min(v, d[i + cols + 1] + D);
        if (x > 0) v = Math.min(v, d[i + cols - 1] + D);
      }
      d[i] = v;
    }
  return d;
}

function buildTerrainMesh(world) {
  const x0 = world.xmin - MARGIN,
    z0 = world.zmin - MARGIN;
  const TW = world.W + 2 * MARGIN,
    TH = world.H + 2 * MARGIN;
  const sx = Math.round(TW / MESH_STEP),
    sz = Math.round(TH / MESH_STEP);
  const vx = sx + 1,
    vz = sz + 1;
  const pos = new Float32Array(vx * vz * 3);
  const col = new Float32Array(vx * vz * 3);
  const hs = new Float32Array(vx * vz);
  for (let j = 0; j < vz; j++)
    for (let i = 0; i < vx; i++) {
      const x = x0 + (i / sx) * TW,
        z = z0 + (j / sz) * TH;
      const h = world.heightAt(x, z);
      const k = j * vx + i;
      hs[k] = h;
      pos[k * 3] = x;
      pos[k * 3 + 1] = h;
      pos[k * 3 + 2] = z;
    }
  const c = new THREE.Color();
  const sand = new THREE.Color(0.66, 0.6, 0.5),
    green = new THREE.Color(0.17, 0.27, 0.11),
    olive = new THREE.Color(0.33, 0.37, 0.2),
    rock = new THREE.Color(0.55, 0.53, 0.49),
    deep = new THREE.Color(0.2, 0.3, 0.28);
  for (let j = 0; j < vz; j++)
    for (let i = 0; i < vx; i++) {
      const k = j * vx + i;
      const h = hs[k];
      const hx = hs[j * vx + Math.min(vx - 1, i + 1)] - hs[j * vx + Math.max(0, i - 1)];
      const hz = hs[Math.min(vz - 1, j + 1) * vx + i] - hs[Math.max(0, j - 1) * vx + i];
      const slope = Math.hypot(hx, hz) / (2 * MESH_STEP);
      const x = pos[k * 3],
        z = pos[k * 3 + 2];
      const nse = fbm(x * 0.003, z * 0.003, 2);
      if (h < 0) c.copy(deep);
      else if (h < 7) c.copy(sand);
      else {
        c.copy(green).lerp(olive, nse);
        c.lerp(rock, clamp((slope - 0.55) * 1.6, 0, 1));
        c.lerp(rock, clamp((h - 650) / 500, 0, 0.85));
      }
      col[k * 3] = c.r;
      col[k * 3 + 1] = c.g;
      col[k * 3 + 2] = c.b;
    }
  const idx = new Uint32Array(sx * sz * 6);
  let p = 0;
  for (let j = 0; j < sz; j++)
    for (let i = 0; i < sx; i++) {
      const a = j * vx + i,
        b = (j + 1) * vx + i,
        c2 = j * vx + i + 1,
        d = (j + 1) * vx + i + 1;
      idx[p++] = a;
      idx[p++] = b;
      idx[p++] = c2;
      idx[p++] = b;
      idx[p++] = d;
      idx[p++] = c2;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  return new THREE.Mesh(g, m);
}

// Stone houses with terracotta roofs along the shore
function buildHouses(world, landDist, water) {
  const MAX = 3200;
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const roofG = new THREE.ConeGeometry(0.75, 0.45, 4).rotateY(Math.PI / 4).translate(0, 0.225, 0);
  const walls = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ roughness: 0.9 }), MAX);
  const roofs = new THREE.InstancedMesh(roofG, new THREE.MeshStandardMaterial({ color: 0xb4532e, roughness: 0.8 }), MAX);
  const m = new THREE.Matrix4(),
    q = new THREE.Quaternion(),
    s = new THREE.Vector3(),
    v = new THREE.Vector3(),
    up = new THREE.Vector3(0, 1, 0);
  const wallCols = [0xe8dfcf, 0xd9ccb3, 0xf2efe6, 0xcfc2a8, 0xe6d3b0].map((h) => new THREE.Color(h));
  let count = 0;
  for (let t = 0; t < 120000 && count < MAX; t++) {
    const x = world.xmin + Math.random() * world.W,
      z = world.zmin + Math.random() * world.H;
    const i = Math.floor((x - world.xmin) / CELL),
      j = Math.floor((z - world.zmin) / CELL);
    const k = j * world.cols + i;
    if (water[k]) continue;
    const d = landDist[k] * CELL;
    if (d < 12 || d > 450) continue;
    if (fbm(x * 0.0018 + 11, z * 0.0018, 3) < 0.53) continue;
    const h = world.heightAt(x, z);
    if (h > 170) continue;
    const slope = Math.abs(world.heightAt(x + 8, z) - world.heightAt(x - 8, z)) + Math.abs(world.heightAt(x, z + 8) - world.heightAt(x, z - 8));
    if (slope > 14) continue;
    const w = 7 + Math.random() * 6,
      dd = 7 + Math.random() * 6,
      hh = 5 + Math.random() * 6;
    q.setFromAxisAngle(up, Math.random() * Math.PI);
    v.set(x, h - 2, z);
    s.set(w, hh + 2, dd);
    m.compose(v, q, s);
    walls.setMatrixAt(count, m);
    walls.setColorAt(count, wallCols[(Math.random() * wallCols.length) | 0]);
    v.set(x, h + hh, z);
    s.set(w * 1.35, w * 0.9, dd * 1.35);
    m.compose(v, q, s);
    roofs.setMatrixAt(count, m);
    count++;
  }
  walls.count = roofs.count = count;
  const g = new THREE.Group();
  g.add(walls, roofs);
  return g;
}

function buildMapCanvas(world, landDist) {
  const { cols, rows, water } = world;
  const c = document.createElement('canvas');
  c.width = cols;
  c.height = rows;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(cols, rows);
  for (let i = 0; i < cols * rows; i++) {
    const o = i * 4;
    if (water[i]) {
      img.data[o] = 22;
      img.data[o + 1] = 92;
      img.data[o + 2] = 118;
    } else {
      const t = Math.min(1, (landDist[i] * CELL) / 2500);
      img.data[o] = 70 + t * 60;
      img.data[o + 1] = 86 + t * 40;
      img.data[o + 2] = 52 + t * 50;
    }
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
