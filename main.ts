// news-image-20261127 r4 — "The world in one picture", Friday 27 November 2026.
//
// A program that draws the day's world news as one 1024x1024 PNG, using only
// the Node 22 standard library. No network, no randomness, no clock: two runs
// write byte-identical files. The picture is a six-panel mosaic: every major
// story of the day gets its own drawn scene plus a short headline, under one
// big date banner, with four more stories in a footer ticker.
//
// Stories (all reported on Friday 27 November 2026):
//   1. Strait of Hormuz — US disables a 2nd ship breaching its Iran blockade;
//      tankers hit by mines; Brent crude $94.61, up 3.5%.
//   2. Brussels — EU summit ends with no budget deal and no 45bn euro loan
//      for Ukraine.
//   3. Washington — hackers breach the US Air Force's Cloud One platform.
//   4. US East Coast — Thanksgiving storms cut power to hundreds of
//      thousands of homes.
//   5. Black Friday — shoppers ditch their screens and hit the malls.
//   6. Congo — Ebola outbreak passes 12,000 cases, 5,900 dead.
// Footer: Spain votes Sunday with conservatives leading; Kenyan cult leader
// Paul Mackenzie convicted over 123 deaths; OpenAI countersues Apple;
// Ukraine offers a Black Sea ceasefire.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Tiny raster canvas (RGB, 8 bit per channel) and a minimal PNG encoder.
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array;
  constructor(w: number, h: number, bg: RGB) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      this.px[i * 3] = bg[0];
      this.px[i * 3 + 1] = bg[1];
      this.px[i * 3 + 2] = bg[2];
    }
  }
  set(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] = c[0];
    this.px[i + 1] = c[1];
    this.px[i + 2] = c[2];
  }
  rect(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w));
    const y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.set(xx, yy, c);
    }
  }
  // Bresenham line, with a square brush of the given thickness.
  line(x0: number, y0: number, x1: number, y1: number, c: RGB, t = 1): void {
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    const r = Math.floor(t / 2);
    for (;;) {
      this.rect(x - r, y - r, t, t, c);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
  }
  circle(cx: number, cy: number, r: number, c: RGB): void {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.floor(Math.sqrt(r * r - dy * dy));
      for (let xx = cx - dx; xx <= cx + dx; xx++) this.set(xx, cy + dy, c);
    }
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB): void {
    for (let dy = -ry; dy <= ry; dy++) {
      const dx = Math.floor(rx * Math.sqrt(1 - (dy * dy) / (ry * ry)));
      for (let xx = cx - dx; xx <= cx + dx; xx++) this.set(xx, cy + dy, c);
    }
  }
  // Even-odd scanline fill for a simple polygon given as [x, y] pairs.
  poly(points: Array<[number, number]>, c: RGB): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of points) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    for (let y = Math.max(0, Math.ceil(minY)); y <= Math.min(this.h - 1, Math.floor(maxY)); y++) {
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [x0, y0] = points[i];
        const [x1, y1] = points[(i + 1) % points.length];
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil(xs[k]));
        const b = Math.min(this.w - 1, Math.floor(xs[k + 1]));
        for (let x = a; x <= b; x++) this.set(x, y, c);
      }
    }
  }
  tri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: RGB): void {
    this.poly([[x0, y0], [x1, y1], [x2, y2]], c);
  }
}

// CRC-32 (IEEE) for PNG chunks.
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
}

function toPNG(cv: Canvas): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(cv.w, 0);
  ihdr.writeUInt32BE(cv.h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type 2 = RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((cv.w * 3 + 1) * cv.h);
  for (let y = 0; y < cv.h; y++) {
    raw[y * (cv.w * 3 + 1)] = 0; // filter: none
    raw.set(cv.px.subarray(y * cv.w * 3, (y + 1) * cv.w * 3), y * (cv.w * 3 + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// 5x7 bitmap font, hand-drawn: each glyph is 7 rows of 5 bits (bit 4 = left).
// ---------------------------------------------------------------------------

const FONT: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0x0c, 0x0c],
  ',': [0, 0, 0, 0, 0x0c, 0x04, 0x08],
  ':': [0, 0x0c, 0x0c, 0, 0x0c, 0x0c, 0],
  ';': [0, 0x0c, 0x0c, 0, 0x0c, 0x04, 0x08],
  "'": [0x04, 0x04, 0x08, 0, 0, 0, 0],
  '-': [0, 0, 0, 0x0e, 0, 0, 0],
  '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  '+': [0, 0x04, 0x04, 0x0e, 0x04, 0x04, 0],
  '=': [0, 0, 0x1f, 0, 0x1f, 0, 0],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0, 0x04],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0, 0x04],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
};

function textWidth(s: string, scale: number): number {
  return s.length * 6 * scale - scale;
}

function drawText(cv: Canvas, s: string, x: number, y: number, scale: number, c: RGB): void {
  let cx = x;
  for (const ch of s.toUpperCase()) {
    const g = FONT[ch] ?? FONT['?'];
    for (let r = 0; r < 7; r++) {
      for (let col = 0; col < 5; col++) {
        if (g[r] & (1 << (4 - col))) cv.rect(cx + col * scale, y + r * scale, scale, scale, c);
      }
    }
    cx += 6 * scale;
  }
}

function drawTextCentered(cv: Canvas, s: string, cx: number, y: number, scale: number, c: RGB): void {
  drawText(cv, s, Math.round(cx - textWidth(s, scale) / 2), y, scale, c);
}

// Word-wrap a string to lines that fit maxWidth at the given scale.
function wrap(s: string, scale: number, maxWidth: number): string[] {
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (textWidth(next, scale) <= maxWidth || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawWrapped(cv: Canvas, s: string, x: number, y: number, scale: number, maxWidth: number, c: RGB, lineGap = 3): number {
  const lines = wrap(s, scale, maxWidth);
  for (let i = 0; i < lines.length; i++) {
    drawText(cv, lines[i], x, y + i * (7 * scale + lineGap), scale, c);
  }
  return y + lines.length * (7 * scale + lineGap);
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

const INK: RGB = [24, 28, 38];
const PAPER: RGB = [247, 241, 227];
const NAVY: RGB = [20, 33, 61];
const GOLD: RGB = [212, 175, 55];
const WHITE: RGB = [255, 255, 255];
const SKY: RGB = [135, 196, 222];
const SEA: RGB = [28, 96, 140];
const SEA_DARK: RGB = [16, 68, 104];
const RED: RGB = [178, 34, 34];
const DARKGREY: RGB = [74, 78, 88];

// ---------------------------------------------------------------------------
// The six drawn scenes. Each receives the panel's scene rectangle.
// ---------------------------------------------------------------------------

function seaWaves(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, SEA);
  cv.rect(x, y, w, 10, SEA_DARK);
  for (let i = 0; i < 5; i++) {
    const wy = y + 22 + i * 16;
    for (let xx = x + 8 + ((i * 53) % 40); xx < x + w - 8; xx += 46) {
      cv.line(xx, wy, xx + 18, wy, [255, 255, 255], 2);
    }
  }
}

// 1. Strait of Hormuz: a big oil tanker on the sea, a spiky naval mine in
//    the foreground, a grey warship on the horizon, gulls above.
function sceneHormuz(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, SKY);
  cv.circle(x + w - 52, y + 34, 24, [255, 214, 90]);
  cv.circle(x + w - 52, y + 34, 24, [255, 214, 90]);
  // gulls
  for (const [gx, gy] of [[x + 40, y + 30], [x + 78, y + 46], [x + 118, y + 26]] as const) {
    cv.line(gx, gy, gx + 8, gy - 6, INK, 2);
    cv.line(gx + 8, gy - 6, gx + 16, gy, INK, 2);
  }
  seaWaves(cv, x, y + 96, w, h - 96);
  // distant warship silhouette
  cv.rect(x + 18, y + 118, 92, 12, DARKGREY);
  cv.rect(x + 44, y + 104, 8, 16, DARKGREY);
  cv.rect(x + 70, y + 110, 4, 10, DARKGREY);
  // oil tanker
  const hx = x + 96;
  const hy = y + 150;
  cv.poly([[hx, hy + 34], [hx + 196, hy + 34], [hx + 182, hy + 66], [hx + 10, hy + 66]], [30, 32, 40]);
  cv.rect(hx + 12, hy + 6, 168, 28, RED);
  cv.rect(hx + 12, hy + 6, 168, 6, [255, 255, 255]);
  cv.rect(hx + 150, hy - 22, 30, 28, WHITE);
  for (let i = 0; i < 3; i++) cv.rect(hx + 156 + i * 8, hy - 16 + (i % 2) * 8, 5, 5, NAVY);
  cv.rect(hx + 22, hy - 12, 14, 18, [255, 180, 60]);
  cv.line(hx + 29, hy - 12, hx + 29, hy - 26, INK, 2);
  // naval mine, lower left foreground
  const mx = x + 52;
  const my = y + h - 58;
  for (let a = 0; a < 8; a++) {
    const ang = (a * Math.PI) / 4;
    cv.line(
      Math.round(mx + Math.cos(ang) * 12), Math.round(my + Math.sin(ang) * 12),
      Math.round(mx + Math.cos(ang) * 24), Math.round(my + Math.sin(ang) * 24),
      INK, 3,
    );
  }
  cv.circle(mx, my, 15, INK);
  cv.circle(mx - 4, my - 4, 4, [90, 90, 90]);
}

// 2. Brussels: the EU flag — a ring of twelve gold stars on blue — above a
//    summit table with empty chairs, the deal undone.
function sceneBrussels(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [16, 42, 92]);
  const cx = x + w / 2;
  const cy = y + 96;
  for (let i = 0; i < 12; i++) {
    const ang = (i * Math.PI) / 6 - Math.PI / 2;
    cv.circle(Math.round(cx + Math.cos(ang) * 62), Math.round(cy + Math.sin(ang) * 62), 7, GOLD);
  }
  cv.circle(cx, cy, 12, GOLD);
  drawTextCentered(cv, 'EU', cx, cy - 8, 2, NAVY);
  // summit table
  cv.rect(x + 24, y + 196, w - 48, 14, [122, 82, 42]);
  cv.rect(x + 24, y + 210, 10, 44, [90, 58, 28]);
  cv.rect(x + w - 34, y + 210, 10, 44, [90, 58, 28]);
  // papers on the table
  for (let i = 0; i < 4; i++) cv.rect(x + 52 + i * 62, y + 186, 34, 10, WHITE);
  // chairs, one tipped over: no deal
  for (let i = 0; i < 4; i++) {
    const chx = x + 46 + i * 66;
    cv.rect(chx, y + 224, 30, 8, [60, 60, 70]);
    cv.rect(chx, y + 232, 6, 22, [60, 60, 70]);
    cv.rect(chx + 24, y + 232, 6, 22, [60, 60, 70]);
  }
  cv.poly([[x + w - 58, y + 236], [x + w - 20, y + 252], [x + w - 26, y + 258], [x + w - 62, y + 244]], [60, 60, 70]);
}

// 3. Cloud One breach: a big white cloud split by a red crack, a lightning
//    bolt, and a server rack with a red alarm light.
function sceneCloudHack(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [214, 228, 240]);
  // server rack, left
  cv.rect(x + 22, y + 130, 74, 116, [52, 58, 68]);
  for (let i = 0; i < 4; i++) {
    cv.rect(x + 30, y + 140 + i * 26, 58, 16, [88, 96, 108]);
    cv.circle(x + 80, y + 148 + i * 26, 3, i === 1 ? RED : [80, 220, 120]);
  }
  cv.circle(x + 59, y + 118, 7, RED);
  cv.circle(x + 59, y + 118, 3, [255, 120, 120]);
  // cloud
  const ccx = x + 196;
  const ccy = y + 96;
  cv.circle(ccx - 52, ccy + 12, 34, WHITE);
  cv.circle(ccx, ccy - 10, 44, WHITE);
  cv.circle(ccx + 52, ccy + 12, 34, WHITE);
  cv.rect(ccx - 86, ccy - 2, 172, 42, WHITE);
  // red crack through the cloud
  cv.line(ccx - 30, ccy - 46, ccx - 8, ccy - 10, RED, 4);
  cv.line(ccx - 8, ccy - 10, ccx - 26, ccy + 18, RED, 4);
  cv.line(ccx - 26, ccy + 18, ccx + 2, ccy + 40, RED, 4);
  // lightning bolt
  cv.poly(
    [
      [x + 250, y + 150], [x + 224, y + 196], [x + 240, y + 196],
      [x + 222, y + 238], [x + 258, y + 184], [x + 242, y + 184],
    ],
    [255, 210, 40],
  );
  drawText(cv, 'CLOUD ONE', x + 128, y + h - 26, 2, INK);
}

// 4. Thanksgiving storm: blackout houses under a storm cloud, rain, a
//    leaning power pole with sagging lines, lightning.
function sceneStorm(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [58, 72, 96]);
  // storm cloud
  cv.circle(x + 90, y + 52, 40, [40, 46, 58]);
  cv.circle(x + 150, y + 38, 48, [40, 46, 58]);
  cv.circle(x + 216, y + 52, 40, [40, 46, 58]);
  cv.rect(x + 56, y + 52, 190, 34, [40, 46, 58]);
  // rain
  for (let i = 0; i < 14; i++) {
    const rx = x + 16 + i * 22;
    const ry = y + 104 + (i % 3) * 14;
    cv.line(rx, ry, rx - 8, ry + 22, [150, 190, 220], 2);
  }
  // houses, windows dark: no power
  for (let i = 0; i < 3; i++) {
    const hx = x + 30 + i * 102;
    const hy = y + 178;
    cv.rect(hx, hy, 74, 62, [28, 30, 38]);
    cv.tri(hx - 6, hy, hx + 37, hy - 30, hx + 80, hy, [20, 22, 28]);
    cv.rect(hx + 12, hy + 16, 14, 14, [12, 12, 16]);
    cv.rect(hx + 46, hy + 16, 14, 14, [12, 12, 16]);
  }
  // leaning power pole with sagging line
  cv.line(x + 288, y + 150, x + 300, y + 246, [24, 24, 28], 6);
  cv.line(x + 278, y + 158, x + 306, y + 162, [24, 24, 28], 4);
  cv.line(x + 300, y + 162, x + 306, y + 200, [24, 24, 28], 2);
  // lightning
  cv.poly(
    [
      [x + 250, y + 96], [x + 232, y + 130], [x + 244, y + 130],
      [x + 230, y + 162], [x + 258, y + 122], [x + 246, y + 122],
    ],
    [255, 210, 40],
  );
}

// 5. Black Friday: a shopfront with a striped awning and a SALE sign, three
//    shopping bags in front.
function sceneBlackFriday(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [232, 222, 200]);
  // shopfront
  cv.rect(x + 24, y + 26, w - 48, 130, [250, 246, 236]);
  cv.rect(x + 24, y + 26, w - 48, 10, NAVY);
  // striped awning
  for (let i = 0; i < 8; i++) {
    cv.rect(x + 24 + i * 35, y + 40, 35, 26, i % 2 === 0 ? RED : WHITE);
  }
  cv.rect(x + 24, y + 66, w - 48, 6, NAVY);
  // SALE sign: gold face, navy border, navy letters
  cv.rect(x + 96, y + 84, 136, 44, NAVY);
  cv.rect(x + 100, y + 88, 128, 36, GOLD);
  drawTextCentered(cv, 'SALE', x + w / 2, y + 96, 4, NAVY);
  // door and window, shoppers silhouettes inside
  cv.rect(x + 44, y + 140, 44, 16, [70, 90, 110]);
  cv.circle(x + 58, y + 132, 5, INK);
  cv.circle(x + 76, y + 132, 5, INK);
  cv.rect(x + w - 92, y + 140, 44, 16, [70, 90, 110]);
  // shopping bags
  const bags: Array<[number, RGB]> = [[x + 56, RED], [x + 136, NAVY], [x + 216, [34, 120, 70]]];
  for (const [bx, col] of bags) {
    const by = y + 176;
    cv.poly([[bx, by], [bx + 64, by], [bx + 58, by + 66], [bx + 6, by + 66]], col);
    cv.line(bx + 16, by, bx + 24, by - 16, INK, 3);
    cv.line(bx + 24, by - 16, bx + 44, by, INK, 3);
    cv.rect(bx + 24, by + 22, 16, 16, WHITE);
  }
}

// 6. Ebola in Congo: a white clinic tent with a red cross, a medicine box
//    and a red ribbon, under a hot sun.
function sceneEbola(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.rect(x, y, w, h, [238, 226, 190]);
  cv.circle(x + w - 48, y + 36, 26, [255, 196, 80]);
  // ground
  cv.rect(x, y + 196, w, h - 196, [196, 164, 110]);
  // clinic tent
  const tx = x + 64;
  const ty = y + 96;
  cv.tri(tx, ty, tx + 100, ty - 62, tx + 200, ty, WHITE);
  cv.rect(tx + 8, ty, 184, 100, WHITE);
  cv.line(tx, ty, tx + 100, ty - 62, INK, 2);
  cv.line(tx + 200, ty, tx + 100, ty - 62, INK, 2);
  // red cross on the tent
  cv.rect(tx + 88, ty - 48, 24, 58, RED);
  cv.rect(tx + 74, ty - 34, 52, 24, RED);
  // door
  cv.tri(tx + 88, ty + 100, tx + 100, ty + 58, tx + 112, ty + 100, NAVY);
  // medicine box
  cv.rect(x + 34, y + 176, 44, 28, [250, 250, 250]);
  cv.rect(x + 44, y + 184, 8, 16, RED);
  cv.rect(x + 38, y + 189, 20, 6, RED);
  // red awareness ribbon: a loop with two tails
  cv.circle(x + 278, y + 188, 10, RED);
  cv.circle(x + 278, y + 188, 5, [238, 226, 190]);
  cv.tri(x + 272, y + 196, x + 282, y + 196, x + 262, y + 220, RED);
  cv.tri(x + 274, y + 196, x + 284, y + 196, x + 294, y + 220, RED);
}

// ---------------------------------------------------------------------------
// Layout: header, six panels, footer ticker.
// ---------------------------------------------------------------------------

interface Panel {
  scene: (cv: Canvas, x: number, y: number, w: number, h: number) => void;
  label: string;
  headline: string;
  sub: string;
  accent: RGB;
}

const PANELS: Panel[] = [
  {
    scene: sceneHormuz,
    label: 'HORMUZ',
    headline: 'US DISABLES 2ND SHIP IN IRAN BLOCKADE',
    sub: 'Tankers hit by mines - Brent $94.61, up 3.5%',
    accent: SEA,
  },
  {
    scene: sceneBrussels,
    label: 'BRUSSELS',
    headline: 'EU SUMMIT ENDS WITH NO UKRAINE DEAL',
    sub: 'No budget pact, no 45bn euro loan',
    accent: [16, 42, 92],
  },
  {
    scene: sceneCloudHack,
    label: 'WASHINGTON',
    headline: 'HACKERS BREACH US AIR FORCE CLOUD',
    sub: 'Cloud One platform hit - data at risk',
    accent: RED,
  },
  {
    scene: sceneStorm,
    label: 'US EAST COAST',
    headline: 'STORMS CUT POWER AFTER THANKSGIVING',
    sub: 'Hundreds of thousands still in the dark',
    accent: [58, 72, 96],
  },
  {
    scene: sceneBlackFriday,
    label: 'BLACK FRIDAY',
    headline: 'SHOPPERS DITCH SCREENS, HIT THE MALLS',
    sub: 'Stores packed as the sales begin',
    accent: [122, 20, 20],
  },
  {
    scene: sceneEbola,
    label: 'CONGO',
    headline: 'EBOLA PASSES 12,000 CASES',
    sub: '5,900 dead in 2nd-largest outbreak',
    accent: [120, 40, 30],
  },
];

function drawPanel(cv: Canvas, p: Panel, x: number, y: number, w: number, h: number): void {
  // drop shadow + white frame
  cv.rect(x + 4, y + 4, w, h, [200, 192, 172]);
  cv.rect(x, y, w, h, WHITE);
  const sceneH = 252;
  p.scene(cv, x + 4, y + 4, w - 8, sceneH);
  // label strip
  const cy = y + 4 + sceneH;
  cv.rect(x + 4, cy, w - 8, 4, p.accent);
  drawText(cv, p.label, x + 14, cy + 12, 2, p.accent);
  drawText(cv, '27 NOV 2026', x + w - 14 - textWidth('27 NOV 2026', 2), cy + 12, 2, [120, 116, 104]);
  // headline (up to 2 lines) + sub-line
  const ty = cy + 38;
  drawWrapped(cv, p.headline, x + 14, ty, 2, w - 28, INK, 2);
  const subY = ty + 2 * (7 * 2 + 2);
  drawWrapped(cv, p.sub, x + 14, subY, 2, w - 28, [96, 100, 110], 2);
}

function draw(): Canvas {
  const cv = new Canvas(W, H, PAPER);

  // Header: kicker + the date, big and unmistakable.
  cv.rect(0, 0, W, 104, NAVY);
  cv.rect(0, 100, W, 4, GOLD);
  drawTextCentered(cv, 'THE WORLD IN ONE PICTURE', W / 2, 16, 2, GOLD);
  drawTextCentered(cv, 'FRIDAY, 27 NOVEMBER 2026', W / 2, 44, 4, WHITE);

  // Six panels, 3 across x 2 down.
  const pw = 328;
  const ph = 392;
  const gx = [8, 344, 680];
  const gy = [112, 512];
  for (let i = 0; i < 6; i++) {
    drawPanel(cv, PANELS[i], gx[i % 3], gy[Math.floor(i / 3)], pw, ph);
  }

  // Footer ticker: four more stories of the day.
  const fy = 912;
  cv.rect(0, fy, W, H - fy, NAVY);
  cv.rect(0, fy, W, 4, GOLD);
  drawText(cv, 'ALSO TODAY:', 16, fy + 18, 2, GOLD);
  drawWrapped(
    cv,
    'SPAIN VOTES SUNDAY AS CONSERVATIVES LEAD - KENYA CULT LEADER CONVICTED OVER 123 DEATHS - OPENAI COUNTERSUES APPLE - UKRAINE OFFERS BLACK SEA CEASEFIRE',
    16, fy + 44, 2, W - 32, WHITE, 4,
  );
  return cv;
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'entry.png'), toPNG(draw()));
