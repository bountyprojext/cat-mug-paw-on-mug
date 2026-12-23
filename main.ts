// The Cat Clearly Did Not Knock Over That Mug
// A fully procedural square illustration: an orange tabby sits in perfect
// composure beside a toppled teal mug, one paw still suspiciously close to
// the rim, eyes wide and looking anywhere but at the coffee spill.
// No dependencies, no assets, no network: a small software canvas drawn at
// 2x and box-downsampled, encoded as PNG with node:zlib only.
import { deflateSync } from "node:zlib";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = 1024;
const SS = 2;                 // supersampling factor
const W = OUT * SS;
const H = OUT * SS;

type RGB = [number, number, number];
const rgb = (hex: string): RGB => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

// ---------------------------------------------------------------- canvas
class Canvas {
  data = new Uint8ClampedArray(W * H * 4);
  private blend(x: number, y: number, c: RGB, a: number) {
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
    const i = (y * W + x) * 4;
    const ia = 1 - a;
    this.data[i] = c[0] * a + this.data[i] * ia;
    this.data[i + 1] = c[1] * a + this.data[i + 1] * ia;
    this.data[i + 2] = c[2] * a + this.data[i + 2] * ia;
    this.data[i + 3] = 255;
  }
  // paint every pixel whose centre (in 1024-space) passes `inside`
  private paint(x0: number, y0: number, x1: number, y1: number,
    inside: (x: number, y: number) => boolean, c: RGB, alpha = 1) {
    const px0 = Math.max(0, Math.floor(x0 * SS)), px1 = Math.min(W - 1, Math.ceil(x1 * SS));
    const py0 = Math.max(0, Math.floor(y0 * SS)), py1 = Math.min(H - 1, Math.ceil(y1 * SS));
    for (let py = py0; py <= py1; py++)
      for (let px = px0; px <= px1; px++)
        if (inside((px + 0.5) / SS, (py + 0.5) / SS)) this.blend(px, py, c, alpha);
  }
  fillVertical(top: RGB, bottom: RGB, y0 = 0, y1 = OUT) {
    for (let py = Math.floor(y0 * SS); py < Math.min(H, y1 * SS); py++) {
      const t = (py / SS - y0) / (y1 - y0);
      const c: RGB = [0, 1, 2].map((k) => top[k] + (bottom[k] - top[k]) * t) as RGB;
      for (let px = 0; px < W; px++) this.blend(px, py, c, 1);
    }
  }
  rect(x: number, y: number, w: number, h: number, c: RGB, a = 1) {
    this.paint(x, y, x + w, y + h, (px, py) => px >= x && px < x + w && py >= y && py < y + h, c, a);
  }
  roundRect(x: number, y: number, w: number, h: number, r: number, c: RGB, a = 1) {
    this.paint(x, y, x + w, y + h, (px, py) => {
      const qx = Math.max(x + r, Math.min(px, x + w - r));
      const qy = Math.max(y + r, Math.min(py, y + h - r));
      return (px - qx) ** 2 + (py - qy) ** 2 <= r * r;
    }, c, a);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1, rot = 0) {
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const R = Math.max(rx, ry);
    this.paint(cx - R, cy - R, cx + R, cy + R, (px, py) => {
      const dx = px - cx, dy = py - cy;
      const u = (dx * cos + dy * sin) / rx, v = (-dx * sin + dy * cos) / ry;
      return u * u + v * v <= 1;
    }, c, a);
  }
  circle(cx: number, cy: number, r: number, c: RGB, a = 1) {
    this.ellipse(cx, cy, r, r, c, a);
  }
  poly(pts: [number, number][], c: RGB, a = 1) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    this.paint(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (px, py) => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
          inside = !inside;
      }
      return inside;
    }, c, a);
  }
  capsule(x1: number, y1: number, x2: number, y2: number, r: number, c: RGB, a = 1) {
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1;
    this.paint(Math.min(x1, x2) - r, Math.min(y1, y2) - r,
      Math.max(x1, x2) + r, Math.max(y1, y2) + r, (px, py) => {
        let t = ((px - x1) * dx + (py - y1) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        return (px - (x1 + t * dx)) ** 2 + (py - (y1 + t * dy)) ** 2 <= r * r;
      }, c, a);
  }
  // smooth thick stroke through points (Catmull-Rom sampled into capsules)
  stroke(pts: [number, number][], r: number, c: RGB, a = 1) {
    const p = [pts[0], ...pts, pts[pts.length - 1]];
    let prev: [number, number] | null = null;
    for (let i = 1; i < p.length - 2; i++) {
      for (let s = 0; s <= 16; s++) {
        const t = s / 16, t2 = t * t, t3 = t2 * t;
        const q: [number, number] = [0, 1].map((k) => 0.5 * (
          2 * p[i][k] + (-p[i - 1][k] + p[i + 1][k]) * t +
          (2 * p[i - 1][k] - 5 * p[i][k] + 4 * p[i + 1][k] - p[i + 2][k]) * t2 +
          (-p[i - 1][k] + 3 * p[i][k] - 3 * p[i + 1][k] + p[i + 2][k]) * t3)) as [number, number];
        if (prev) this.capsule(prev[0], prev[1], q[0], q[1], r, c, a);
        prev = q;
      }
    }
  }
  arcStroke(cx: number, cy: number, r: number, thick: number,
    a0: number, a1: number, c: RGB, alpha = 1, ryScale = 1) {
    const R = r + thick;
    this.paint(cx - R, cy - R * ryScale - thick, cx + R, cy + R * ryScale + thick, (px, py) => {
      const dx = px - cx, dy = (py - cy) / ryScale;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - r) > thick / 2) return false;
      let ang = Math.atan2(dy, dx);
      while (ang < a0) ang += Math.PI * 2;
      return ang <= a1;
    }, c, alpha);
  }
  // irregular puddle: radius modulated by a few seeded harmonics
  blob(cx: number, cy: number, rx: number, ry: number, seed: number, c: RGB, a = 1) {
    const harm = [0, 1, 2, 3].map((i) => {
      const v = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
      return { k: 2 + i, amp: 0.10 + 0.10 * (v - Math.floor(v)), ph: (v * 7) % (Math.PI * 2) };
    });
    this.paint(cx - rx * 1.35, cy - ry * 1.35, cx + rx * 1.35, cy + ry * 1.35, (px, py) => {
      const u = (px - cx) / rx, v = (py - cy) / ry;
      const d = Math.hypot(u, v);
      if (d > 1.35) return false;
      const ang = Math.atan2(v, u);
      let edge = 1;
      for (const h of harm) edge += h.amp * Math.sin(h.k * ang + h.ph) * 0.55;
      return d <= edge;
    }, c, a);
  }
  glow(cx: number, cy: number, r: number, c: RGB, strength: number) {
    this.paint(cx - r, cy - r, cx + r, cy + r, () => true, c, 0); // bounds warm-up no-op
    const px0 = Math.max(0, Math.floor((cx - r) * SS)), px1 = Math.min(W - 1, Math.ceil((cx + r) * SS));
    const py0 = Math.max(0, Math.floor((cy - r) * SS)), py1 = Math.min(H - 1, Math.ceil((cy + r) * SS));
    for (let py = py0; py <= py1; py++)
      for (let px = px0; px <= px1; px++) {
        const d = Math.hypot(px / SS - cx, py / SS - cy) / r;
        if (d < 1) this.blend(px, py, c, strength * (1 - d) ** 2);
      }
  }
  softShadow(cx: number, cy: number, rx: number, ry: number, strength: number) {
    for (let i = 6; i >= 1; i--)
      this.ellipse(cx, cy, rx * (0.72 + i * 0.07), ry * (0.72 + i * 0.07),
        rgb("#3a1f10"), strength / 6);
  }
}

// ---------------------------------------------------------------- palette
const C = {
  wallTop: rgb("#f7e3c2"), wallBot: rgb("#eecfa3"),
  tile: rgb("#e4c491"), frame: rgb("#fff6e6"),
  sky: rgb("#bfe3ee"), skyLow: rgb("#fdeecb"), sun: rgb("#ffd968"),
  leaf: rgb("#5d9c59"), leafDark: rgb("#40703e"), pot: rgb("#c96f4a"),
  woodTop: rgb("#b57a4a"), woodBot: rgb("#8a5730"), woodLine: rgb("#7c4c28"),
  fur: rgb("#f0a04b"), furLight: rgb("#f7bc72"), furDark: rgb("#d97f2e"),
  stripe: rgb("#c96a1e"), cream: rgb("#fff1dc"), pink: rgb("#f49bb4"),
  nose: rgb("#e56b8c"), ink: rgb("#33241a"), iris: rgb("#5da65a"),
  irisDark: rgb("#2f6b35"), blush: rgb("#f6a58e"),
  teal: rgb("#1f8a8c"), tealDark: rgb("#146668"), tealLight: rgb("#35a8a5"),
  coffee: rgb("#4a2a16"), coffeeLight: rgb("#7a4a26"), foam: rgb("#c89b6a"),
  white: rgb("#fffaf0"),
};

function drawScene(g: Canvas) {
  // ---- kitchen wall, warm morning light
  g.fillVertical(C.wallTop, C.wallBot, 0, 648);
  for (let y = 108; y < 648; y += 108) g.rect(0, y, OUT, 3, C.tile, 0.55);
  for (let x = 128; x < OUT; x += 256) g.rect(x, 0, 3, 648, C.tile, 0.35);
  g.glow(180, 90, 720, rgb("#fff3d0"), 0.5);

  // window, upper right, with a low sun and a sill plant
  g.roundRect(688, 64, 272, 330, 26, C.frame);
  g.roundRect(708, 84, 232, 290, 18, C.sky);
  g.rect(708, 262, 232, 112, C.skyLow, 0.75);
  g.circle(868, 168, 42, C.sun);
  g.glow(868, 168, 130, C.sun, 0.45);
  g.ellipse(778, 344, 66, 30, rgb("#a8cfa0"));
  g.ellipse(896, 350, 42, 24, rgb("#93c48c"));
  g.rect(818, 84, 12, 290, C.frame);
  g.rect(708, 220, 232, 12, C.frame);
  g.roundRect(676, 388, 296, 22, 9, C.frame);
  g.poly([[724, 388], [776, 388], [766, 342], [734, 342]], C.pot);
  for (const [lx, ly, lr, rot] of [[732, 322, 30, -0.7], [752, 306, 34, -0.2],
    [774, 320, 30, 0.5], [742, 332, 26, -1.1], [766, 334, 26, 1.0]] as const)
    g.ellipse(lx, ly, lr, lr * 0.45, C.leaf, 1, rot);
  g.ellipse(752, 318, 16, 9, C.leafDark, 1, -0.4);

  // little framed fish print, upper left — the cat is not looking at it either
  g.roundRect(66, 92, 168, 128, 12, rgb("#a9713f"));
  g.roundRect(80, 106, 140, 100, 8, C.frame);
  g.ellipse(142, 156, 44, 24, C.teal);
  g.poly([[182, 156], [212, 132], [212, 180]], C.tealDark);
  g.circle(122, 148, 6, C.white);
  g.circle(122, 148, 3, C.ink);
  g.arcStroke(96, 156, 10, 4, Math.PI * 0.6, Math.PI * 1.4, C.tealDark);

  // ---- wooden counter
  g.fillVertical(C.woodTop, C.woodBot, 648, OUT);
  g.rect(0, 648, OUT, 8, rgb("#c98d58"));
  for (const y of [742, 846, 950]) g.rect(0, y, OUT, 4, C.woodLine, 0.5);
  for (const [x, y, len] of [[90, 700, 300], [560, 706, 260], [180, 800, 340],
    [700, 812, 240], [60, 905, 280], [620, 918, 300]] as const)
    g.capsule(x, y, x + len, y, 3, C.woodLine, 0.28);

  // soft contact shadows
  g.softShadow(398, 962, 285, 58, 0.55);
  g.softShadow(792, 918, 185, 44, 0.5);

  // ---- the evidence: coffee spill spreading from the mug's mouth
  g.blob(772, 936, 228, 60, 7, C.coffee);
  g.blob(700, 912, 150, 44, 21, C.coffee);
  g.capsule(690, 884, 742, 922, 17, C.coffee);          // stream from the lip
  g.ellipse(806, 924, 120, 20, C.coffeeLight, 0.55, -0.05);
  g.ellipse(690, 906, 62, 12, C.foam, 0.5, -0.08);
  g.ellipse(862, 950, 74, 11, C.foam, 0.28, -0.04);
  for (const [x, y, r] of [[560, 958, 13], [612, 986, 9], [980, 896, 12],
    [946, 968, 8], [520, 918, 8], [1002, 940, 7], [660, 990, 7]] as const)
    g.ellipse(x, y, r, r * 0.55, C.coffee);
  // one wet paw print, halfway between spill and suspect
  g.ellipse(664, 982, 16, 12, C.coffee, 0.8, 0.4);
  for (const [x, y] of [[644, 966], [662, 958], [680, 962], [690, 974]] as const)
    g.circle(x, y, 7, C.coffee, 0.85);
  // escaped sugar cubes
  for (const [x, y, s, rot] of [[906, 888, 32, 0.4], [946, 914, 27, -0.3]] as const) {
    const pts: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [
      x + (u * Math.cos(rot) - v * Math.sin(rot)) * s / 2,
      y + (u * Math.sin(rot) + v * Math.cos(rot)) * s / 2]);
    g.poly(pts, C.white);
    g.poly([pts[0], pts[1], [x, y]], rgb("#e8dcc8"));
  }

  // ---- body: upright, composed, butter wouldn't melt
  g.ellipse(398, 856, 248, 158, C.fur);                  // haunches
  g.ellipse(398, 692, 202, 238, C.fur);                  // torso
  g.ellipse(398, 690, 202, 238, C.furLight, 0.0);
  g.ellipse(330, 620, 120, 180, C.furLight, 0.45, 0.25); // lit side
  g.ellipse(398, 736, 122, 186, C.cream);                // chest bib
  // haunch feet peeking out at the sides
  g.ellipse(228, 946, 72, 36, C.fur);
  g.ellipse(572, 946, 72, 36, C.fur);
  // (haunch feet sit under the curled tail, so no toe lines here)
  // side stripes
  for (const [x, y, a] of [[238, 700, 0.5], [232, 772, 0.35], [560, 700, -0.5],
    [566, 772, -0.35]] as const)
    g.capsule(x, y, x + Math.sin(a) * 52, y + 34, 10, C.stripe, 0.75);
  // grounded front leg, placed with great innocence
  g.capsule(322, 716, 322, 902, 44, C.fur);
  g.capsule(306, 730, 306, 890, 16, C.furLight, 0.6);
  g.ellipse(322, 926, 60, 34, C.cream);
  for (const dx of [-24, 0, 24]) g.capsule(322 + dx, 906, 322 + dx, 932, 4, C.stripe, 0.65);
  // tail curled primly around the front, outlined so it reads against the body
  const tailPts: [number, number][] = [[212, 848], [168, 928], [248, 984],
    [420, 994], [548, 968], [606, 922]];
  g.stroke(tailPts, 38, C.stripe, 0.55);
  g.stroke(tailPts, 33, C.fur);
  g.stroke(tailPts.map(([x, y]) => [x, y - 12] as [number, number]), 13, C.furLight, 0.65);
  for (const [x, y, a] of [[188, 912, 0.85], [300, 976, 0.25], [452, 988, 0.0],
    [562, 956, -0.55]] as const)
    g.capsule(x - Math.sin(a) * 28, y - Math.cos(a) * 28,
      x + Math.sin(a) * 28, y + Math.cos(a) * 28, 10, C.stripe, 0.9);
  g.circle(606, 922, 32, C.cream);                       // cream tail tip
  g.arcStroke(606, 922, 32, 5, Math.PI * 0.4, Math.PI * 1.5, C.stripe, 0.5);
  // the other front leg, extended toward the scene of the non-crime
  g.capsule(478, 706, 628, 762, 42, C.fur);
  g.capsule(486, 690, 620, 744, 15, C.furLight, 0.55);

  // ---- head
  // ears first, tall and alert (a cat with nothing to hide)
  g.poly([[272, 332], [238, 128], [398, 224]], C.fur);
  g.poly([[524, 332], [560, 128], [400, 224]], C.fur);
  g.poly([[284, 302], [264, 176], [362, 236]], C.pink);
  g.poly([[512, 302], [534, 176], [436, 236]], C.pink);
  g.poly([[290, 292], [278, 202], [344, 240]], rgb("#f7bcc9"));
  g.poly([[506, 292], [520, 202], [452, 240]], rgb("#f7bcc9"));
  // cheek fluff
  g.poly([[238, 430], [196, 500], [252, 512]], C.fur);
  g.poly([[558, 430], [600, 500], [544, 512]], C.fur);
  g.ellipse(398, 398, 196, 182, C.fur);
  g.ellipse(322, 330, 120, 110, C.furLight, 0.5, -0.4);
  // forehead tabby stripes
  for (const [x, len] of [[352, 54], [398, 66], [444, 54]] as const)
    g.capsule(x, 238, x, 238 + len, 10, C.stripe, 0.85);
  for (const s of [-1, 1]) {
    g.capsule(398 + s * 150, 360, 398 + s * 182, 372, 9, C.stripe, 0.7);
    g.capsule(398 + s * 148, 412, 398 + s * 180, 416, 9, C.stripe, 0.7);
  }
  // muzzle
  g.ellipse(398, 500, 104, 68, C.cream);
  g.ellipse(398, 548, 52, 30, C.cream);
  g.ellipse(282, 486, 34, 20, C.blush, 0.55, -0.2);
  g.ellipse(514, 486, 34, 20, C.blush, 0.55, 0.2);
  // nose + small, unbothered mouth
  g.poly([[374, 466], [422, 466], [398, 494]], C.nose);
  g.ellipse(398, 468, 24, 10, C.nose);
  g.capsule(398, 494, 398, 508, 4, C.ink, 0.8);
  g.arcStroke(378, 506, 20, 5, Math.PI * 0.15, Math.PI * 0.95, C.ink, 0.85);
  g.arcStroke(418, 506, 20, 5, Math.PI * 0.05, Math.PI * 0.85, C.ink, 0.85);
  // enormous innocent eyes, gazing up and away from the mug
  for (const ex of [318, 478]) {
    g.ellipse(ex, 398, 47, 58, C.white);
    g.ellipse(ex - 13, 384, 36, 47, C.iris);
    g.ellipse(ex - 13, 384, 36, 47, C.irisDark, 0.0);
    g.ellipse(ex - 16, 382, 19, 30, C.ink);
    g.circle(ex - 24, 364, 11, C.white);
    g.circle(ex - 4, 398, 6, C.white, 0.9);
    g.arcStroke(ex, 398, 52, 7, Math.PI * 1.08, Math.PI * 1.92, C.ink, 0.9, 58 / 47);
    // raised, guileless brow line
    g.arcStroke(ex, 322, 40, 6, Math.PI * 1.15, Math.PI * 1.85, C.stripe, 0.8, 0.55);
  }
  // whiskers, fanned with dignity
  for (const s of [-1, 1])
    for (const [dy, lift] of [[-16, -34], [2, -6], [20, 24]] as const) {
      g.stroke([[398 + s * 62, 492 + dy], [398 + s * 150, 486 + dy + lift * 0.5],
        [398 + s * 232, 482 + dy + lift]], 3.5, rgb("#8a5a34"), 0.55);
      g.stroke([[398 + s * 62, 489 + dy], [398 + s * 150, 483 + dy + lift * 0.5],
        [398 + s * 232, 479 + dy + lift]], 3.5, C.white, 0.95);
    }

  // ---- the mug, freshly toppled, mouth toward the spill
  const tilt = -0.30;                                    // axis tilt (radians)
  const mx = 800, my = 824;                              // mug centre
  const ax = Math.cos(tilt), ay = Math.sin(tilt);        // along the mug
  const bx = -ay, by = ax;                               // across the mug
  const halfLen = 98, halfDia = 76;
  const corner = (u: number, v: number): [number, number] =>
    [mx + ax * u + bx * v, my + ay * u + by * v];
  // handle loop on the upper side
  const [hx, hy] = corner(6, -halfDia - 6);
  g.arcStroke(hx, hy, 52, 21, Math.PI * 0.95, Math.PI * 2.05, C.tealDark, 1, 0.92);
  g.arcStroke(hx, hy, 52, 10, Math.PI * 1.05, Math.PI * 1.95, C.tealLight, 0.8, 0.92);
  // body: rounded barrel from mouth (u=-halfLen) to base (u=+halfLen)
  const barrel: [number, number][] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, u = -halfLen + 2 * halfLen * t;
    const bulge = halfDia * (0.94 + 0.06 * Math.sin(t * Math.PI));
    barrel.push(corner(u, -bulge));
  }
  for (let i = 24; i >= 0; i--) {
    const t = i / 24, u = -halfLen + 2 * halfLen * t;
    const bulge = halfDia * (0.94 + 0.06 * Math.sin(t * Math.PI));
    barrel.push(corner(u, bulge));
  }
  g.poly(barrel, C.teal);
  // shading bands along the barrel
  for (const [v, wdt, col, a] of [[-46, 30, C.tealLight, 0.75], [44, 40, C.tealDark, 0.65]] as const) {
    const band: [number, number][] = [];
    for (let i = 0; i <= 16; i++) band.push(corner(-halfLen + 12 + (2 * halfLen - 24) * i / 16, v - wdt / 2));
    for (let i = 16; i >= 0; i--) band.push(corner(-halfLen + 12 + (2 * halfLen - 24) * i / 16, v + wdt / 2));
    g.poly(band, col, a);
  }
  // cheerful polka dots, now sideways
  for (const [u, v, r] of [[-48, -18, 15], [8, 22, 17], [56, -26, 14],
    [-6, -44, 11], [48, 38, 11]] as const) {
    const [dx2, dy2] = corner(u, v);
    g.circle(dx2, dy2, r, C.white, 0.92);
  }
  // base disc (right end) and mouth (left end, coffee still inside)
  const [baseX, baseY] = corner(halfLen, 0);
  g.ellipse(baseX, baseY, 30, halfDia * 0.94, C.tealDark, 1, tilt);
  g.ellipse(baseX, baseY, 19, halfDia * 0.78, C.teal, 1, tilt);
  const [mouthX, mouthY] = corner(-halfLen, 0);
  g.ellipse(mouthX, mouthY, 34, halfDia * 0.96, C.white, 1, tilt);
  g.ellipse(mouthX, mouthY, 26, halfDia * 0.84, C.coffee, 1, tilt);
  g.ellipse(mouthX - 4, mouthY + 26, 15, 30, C.coffeeLight, 0.8, tilt);
  g.ellipse(mouthX - 6, mouthY - 30, 10, 18, C.foam, 0.65, tilt);
  // a drip escaping the lip
  g.capsule(mouthX - 8, mouthY + 52, mouthX - 16, mouthY + 84, 8, C.coffee);

  // the extended paw, resting innocently on top of the mug barrel
  g.ellipse(664, 770, 54, 38, C.cream, 1, 0.35);
  for (const t of [-0.45, 0, 0.45])
    g.capsule(664 + Math.cos(0.35 + t) * 28, 770 + Math.sin(0.35 + t) * 24,
      664 + Math.cos(0.35 + t) * 48, 770 + Math.sin(0.35 + t) * 36, 4, C.stripe, 0.6);
  g.ellipse(692, 788, 15, 9, C.coffee, 0.5, 0.4);        // coffee on the paw. Coincidence.

  // faint steam curls rising off the spill — clearly someone else's coffee
  for (const [sx, ph] of [[742, 0], [828, 2.1]] as const) {
    const pts: [number, number][] = [];
    for (let i = 0; i <= 5; i++)
      pts.push([sx + Math.sin(ph + i * 1.2) * 13, 872 - i * 30]);
    g.stroke(pts, 4, C.white, 0.16);
    g.stroke(pts, 2, C.white, 0.22);
  }
  // airborne droplets, frozen mid-splash
  for (const [x, y, r] of [[652, 852, 8], [676, 820, 6], [630, 884, 6],
    [706, 842, 5]] as const)
    g.circle(x, y, r, C.coffee, 0.9);

  // warm vignette to close the frame
  g.glow(512, 470, 780, rgb("#fff0d4"), 0.16);
  for (let i = 0; i < 3; i++)
    g.arcStroke(512, 512, 730 + i * 30, 34, 0, Math.PI * 2, rgb("#5a3418"), 0.07);
}

// ---------------------------------------------------------------- PNG out
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(g: Canvas): Buffer {
  // box-downsample SSxSS -> OUTxOUT, then filter-0 scanlines
  const raw = Buffer.alloc(OUT * (1 + OUT * 4));
  for (let y = 0; y < OUT; y++) {
    let o = y * (1 + OUT * 4);
    raw[o++] = 0;
    for (let x = 0; x < OUT; x++) {
      for (let k = 0; k < 4; k++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++)
          for (let dx = 0; dx < SS; dx++)
            sum += g.data[((y * SS + dy) * W + x * SS + dx) * 4 + k];
        raw[o++] = Math.round(sum / (SS * SS));
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(OUT, 0); ihdr.writeUInt32BE(OUT, 4);
  ihdr[8] = 8; ihdr[9] = 6;                       // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const canvas = new Canvas();
drawScene(canvas);
const png = encodePng(canvas);
mkdirSync("output", { recursive: true });
writeFileSync(join("output", "entry.png"), png);
if (existsSync("/output")) writeFileSync("/output/entry.png", png);
console.log(`wrote entry.png ${OUT}x${OUT}, ${png.length} bytes`);
