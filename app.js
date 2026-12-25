'use strict';

/* ---------- Constants and small helpers ---------- */

const TILE = 16, MAX_TILES = 3, MAP = 40, MAP_PX = MAP * TILE;
const MAX_FRAMES = 6, MAX_FPS = 12, DEFAULT_FPS = 6;
const PALETTE_SIZE = 24, HISTORY_LIMIT = 200, STORAGE_KEY = 'sprite-workshop-v1';
const DRAW_TOOLS = [
  ['pencil', 'Pencil', 'b'], ['eraser', 'Eraser', 'e'], ['fill', 'Fill', 'g'], ['pick', 'Pick colour', 'i'],
  ['line', 'Line', 'l'], ['rect', 'Rectangle', 'r'], ['ellipse', 'Ellipse', 'o'], ['select', 'Select and move', 'm'], ['hand', 'Move canvas', 'h'],
];
const WORLD_TOOLS = [
  ['stamp', 'Stamp', 'b'], ['eraser', 'Eraser', 'e'], ['fill', 'Fill ground', 'g'], ['pick', 'Pick sprite', 'i'],
  ['hand', 'Move map', 'h'], ['walk', 'Walk around', 'p'],
];

const $ = id => document.getElementById(id);
const $$ = selector => [...document.querySelectorAll(selector)];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const newId = () => Math.random().toString(36).slice(2, 10);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const fileSlug = name => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'sprites';

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function iconSvg(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/** Yields every cell on a straight line, both ends included. */
function* lineCells(x0, y0, x1, y1) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  while (true) {
    yield [x0, y0];
    if (x0 === x1 && y0 === y1) return;
    const doubled = 2 * error;
    if (doubled >= dy) { error += dy; x0 += sx; }
    if (doubled <= dx) { error += dx; y0 += sy; }
  }
}

/** Calls visit(index) for each connected cell for which matches(index) is true. */
function floodFill(width, height, x, y, matches, visit) {
  const seen = new Uint8Array(width * height), stack = [y * width + x];
  while (stack.length) {
    const index = stack.pop();
    if (seen[index] || !matches(index)) continue;
    seen[index] = 1;
    visit(index);
    const cx = index % width;
    if (cx > 0) stack.push(index - 1);
    if (cx < width - 1) stack.push(index + 1);
    if (index >= width) stack.push(index - width);
    if (index < width * (height - 1)) stack.push(index + width);
  }
}

/* ---------- Colour: pixels are 32-bit ABGR, 0 is transparent ---------- */

function hexToPixel(hex) {
  const n = parseInt(hex.slice(1, 7), 16), alpha = hex.length === 9 ? parseInt(hex.slice(7), 16) : 255;
  return ((alpha << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
}

function pixelToHex(pixel, withAlpha = false) {
  const byte = shift => ((pixel >>> shift) & 255).toString(16).padStart(2, '0');
  return `#${byte(0)}${byte(8)}${byte(16)}${withAlpha && pixel >>> 24 < 255 ? byte(24) : ''}`;
}

function parseHex(text) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return null;
  const digits = match[1].length === 3 ? [...match[1]].map(d => d + d).join('') : match[1];
  return `#${digits.toLowerCase()}`;
}

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
  let h = 0;
  if (delta) h = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { h: h * 60, s: max ? delta / max : 0, v: max };
}

function hsvToHex({ h, s, v }) {
  const channel = n => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/* ---------- Palettes: every palette holds exactly PALETTE_SIZE colours, so any two can be swapped ---------- */

const createPalette = (name, colors) => ({ id: newId(), name, colors: [...colors] });
const isComplete = palette => palette.colors.length === PALETTE_SIZE;

/** Reads the text of a Lospec .hex file: one colour per line. Throws a message that says what to fix. */
function parsePaletteText(name, text) {
  const entries = text.split(/[\s,;]+/).filter(Boolean), colors = entries.map(parseHex);
  const wrong = entries.find((_, i) => !colors[i]);
  if (!entries.length) throw new Error(`${name} has no colours in it.`);
  if (wrong) throw new Error(`"${wrong.slice(0, 24)}" isn't a hex colour. Use one colour per line, such as ff8800.`);
  const difference = colors.length - PALETTE_SIZE;
  if (difference) throw new Error(`${name} has ${plural(colors.length, 'colour')}, but palettes need exactly ${PALETTE_SIZE}. ${difference > 0 ? `Remove ${difference}` : `Add ${-difference}`} and try again.`);
  const repeated = colors.find((color, i) => colors.indexOf(color) !== i);
  if (repeated) throw new Error(`${name} lists ${repeated} more than once. Palettes need ${PALETTE_SIZE} different colours.`);
  return createPalette(name, colors);
}

/** Recognises a Lospec palette page or its .hex file. */
function parseLospecUrl(text) {
  const match = /^(?:https?:\/\/)?(?:www\.)?lospec\.com\/palette-list\/([\w-]+)(?:\.hex)?\/?$/i.exec(text.trim());
  return match && { name: match[1].toLowerCase(), url: `https://lospec.com/palette-list/${match[1].toLowerCase()}.hex` };
}

/** OKLab coordinates, where distance matches how different two colours look. */
function pixelToLab(pixel) {
  const linear = shift => { const c = ((pixel >>> shift) & 255) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
  const r = linear(0), g = linear(8), b = linear(16);
  const l = Math.cbrt(.4122 * r + .5363 * g + .0815 * b), m = Math.cbrt(.2119 * r + .6807 * g + .1074 * b), s = Math.cbrt(.0883 * r + .2817 * g + .63 * b);
  return [.2105 * l + .7936 * m - .0041 * s, 1.978 * l - 2.4286 * m + .4506 * s, .0259 * l + .7828 * m - .8087 * s];
}

/** Returns a function that turns a pixel of one palette into a pixel of another. Transparency is kept. */
function createRecolor(from, to, mode) {
  const known = new Map(), targets = to.map(hexToPixel), labs = targets.map(pixelToLab);
  if (mode === 'slot') from.forEach((color, i) => { if (to[i]) known.set(hexToPixel(color), targets[i]); });
  const closest = pixel => {
    const lab = pixelToLab(pixel), distances = labs.map(other => Math.hypot(...lab.map((value, i) => value - other[i])));
    return targets[distances.indexOf(Math.min(...distances))];
  };
  return pixel => {
    if (!pixel) return 0;
    const opaque = (pixel | 0xff000000) >>> 0;
    if (!known.has(opaque)) known.set(opaque, mode === 'closest' ? closest(opaque) : opaque);
    return ((known.get(opaque) & 0xffffff) | (pixel & 0xff000000)) >>> 0;
  };
}

function recolorSprites(sprites, recolor) {
  return sprites.map(sprite => {
    const frames = sprite.frames.map(px => px.map(recolor));
    return frames.every((px, i) => samePixels(px, sprite.frames[i])) ? sprite : { ...sprite, frames };
  });
}

function offPaletteColors(sprites, colors) {
  const listed = new Set(colors.map(hexToPixel)), found = new Set();
  for (const { frames } of sprites) for (const px of frames) for (const pixel of px) if (pixel && !listed.has((pixel | 0xff000000) >>> 0)) found.add(pixel);
  return found;
}

/* ---------- Sprites and sets. Sprites and maps are never changed in place, so undo can keep old ones ---------- */

/** frames holds one to six pixel arrays; a sprite with a single frame doesn't move. */
function createSprite({ name, w = 1, h = 1, layer = 'object', solid = false, fps = DEFAULT_FPS, frames }) {
  return { id: newId(), name, w, h, layer, solid, fps, frames: frames ?? [new Uint32Array(w * h * TILE * TILE)] };
}

const emptyWorld = () => ({ ground: Array(MAP * MAP).fill(null), objects: [] });

function createSet(name, palettes, activeIndex = 0) {
  const copies = palettes.map(palette => createPalette(palette.name, palette.colors));
  return { id: newId(), name, palettes: copies, paletteId: (copies[activeIndex] ?? copies[0]).id, sprites: [createSprite({ name: 'Sprite 1' })], world: emptyWorld() };
}

function pixelsToCanvas(px, width, height) {
  const canvas = makeCanvas(width, height);
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, px.byteLength), width, height), 0, 0);
  return canvas;
}

const spriteCanvases = new WeakMap();
function spriteCanvas(sprite, frame = 0) {
  const px = sprite.frames[frame];
  if (!spriteCanvases.has(px)) spriteCanvases.set(px, pixelsToCanvas(px, sprite.w * TILE, sprite.h * TILE));
  return spriteCanvases.get(px);
}

/** The frame an animation shows after the given number of milliseconds. */
const frameAt = ({ frames, fps }, time) => Math.floor(time / 1000 * fps) % frames.length;

/** All frames side by side, for export. */
function frameStrip(sprite) {
  const width = sprite.w * TILE, canvas = makeCanvas(width * sprite.frames.length, sprite.h * TILE), ctx = canvas.getContext('2d');
  sprite.frames.forEach((_, i) => ctx.drawImage(spriteCanvas(sprite, i), i * width, 0));
  return canvas;
}

/** Copies a rectangle out of a pixel array; anything outside the source is transparent. */
function cropPixels(px, width, height, x, y, w, h) {
  const out = new Uint32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const sx = x + i, sy = y + j;
    if (sx >= 0 && sy >= 0 && sx < width && sy < height) out[j * w + i] = px[sy * width + sx];
  }
  return out;
}

function transformPixels(px, w, h, kind) {
  const out = new Uint32Array(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const target = kind === 'flipX' ? y * w + (w - 1 - x) : kind === 'flipY' ? (h - 1 - y) * w + x : x * h + (h - 1 - y);
    out[target] = px[y * w + x];
  }
  return out;
}

const samePixels = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

function uniqueName(name, taken) {
  let candidate = name;
  for (let n = 2; taken.has(candidate); n++) candidate = `${name} ${n}`;
  taken.add(candidate);
  return candidate;
}

/* ---------- Set file format: readable JSON with run-length encoded pixels ---------- */

function encodeRuns(values) {
  const runs = [];
  for (const value of values) {
    if (runs.length && runs[runs.length - 1] === value) runs[runs.length - 2]++;
    else runs.push(1, value);
  }
  return runs;
}

function decodeRuns(runs, length) {
  const out = [];
  for (let i = 0; i < runs.length; i += 2) {
    if (!(runs[i] > 0) || out.length + runs[i] > length) throw new Error('The file has damaged pixel data.');
    for (let n = 0; n < runs[i]; n++) out.push(runs[i + 1]);
  }
  if (out.length !== length) throw new Error('The file has incomplete pixel data.');
  return out;
}

function serializeSet(set) {
  const index = new Map(set.sprites.map((sprite, i) => [sprite.id, i]));
  return {
    format: 'sprite-set', version: 2, name: set.name, tileSize: TILE,
    palettes: set.palettes.map(({ name, colors }) => ({ name, colors })), activePalette: set.palettes.findIndex(p => p.id === set.paletteId),
    sprites: set.sprites.map(({ name, w, h, layer, solid, fps, frames }) => {
      const colors = [...new Set(frames.flatMap(px => [...new Set(px)]))], lookup = new Map(colors.map((color, i) => [color, i]));
      return { name, width: w, height: h, layer, solid, colors: colors.map(c => c ? pixelToHex(c, true) : '#00000000'), fps, frames: frames.map(px => encodeRuns(Array.from(px, c => lookup.get(c)))) };
    }),
    map: {
      width: MAP, height: MAP, ground: encodeRuns(set.world.ground.map(id => index.get(id) ?? -1)),
      objects: set.world.objects.filter(o => index.has(o.sprite)).map(o => [index.get(o.sprite), o.x, o.y]),
    },
  };
}

function parseSet(data) {
  if (data?.format !== 'sprite-set' || !Array.isArray(data.sprites)) throw new Error('This JSON file is not a sprite set.');
  const isSize = n => Number.isInteger(n) && n >= 1 && n <= MAX_TILES;
  const sprites = data.sprites.map((item, i) => {
    if (!isSize(item.width) || !isSize(item.height)) throw new Error(`Sprite ${i + 1} is larger than 3 × 3 tiles.`);
    const colors = item.colors.map(c => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c) && !/^#.{6}00$/.test(c) ? hexToPixel(c) : 0);
    // Files saved before animation hold one frame in "pixels".
    const frames = (item.frames ?? [item.pixels]).slice(0, MAX_FRAMES).map(runs => Uint32Array.from(decodeRuns(runs, item.width * item.height * TILE * TILE), n => colors[n] ?? 0));
    if (!frames.length) throw new Error(`Sprite ${i + 1} has no frames.`);
    return createSprite({ name: String(item.name || `Sprite ${i + 1}`).slice(0, 40), w: item.width, h: item.height, layer: item.layer === 'ground' ? 'ground' : 'object', solid: !!item.solid, fps: clamp(Math.round(item.fps) || DEFAULT_FPS, 1, MAX_FPS), frames });
  });
  // Files saved before palettes could be swapped hold a single "palette" list of any length.
  const readColors = colors => [...new Set((colors ?? []).map(c => parseHex(String(c))).filter(Boolean))].slice(0, 256);
  const palettes = (Array.isArray(data.palettes) ? data.palettes : [{ name: 'Original', colors: data.palette }])
    .map(item => createPalette(String(item.name || 'Palette').slice(0, 40), readColors(item.colors))).filter(p => p.colors.length);
  if (!palettes.some(isComplete)) palettes.push(starterPalette());
  const set = createSet(String(data.name || 'Imported set').slice(0, 40), palettes, data.activePalette);
  if (sprites.length) set.sprites = sprites;
  if (data.map?.width === MAP && data.map?.height === MAP) {
    set.world = {
      ground: decodeRuns(data.map.ground, MAP * MAP).map(i => sprites[i]?.id ?? null),
      objects: data.map.objects.filter(([i, x, y]) => sprites[i] && Number.isInteger(x) && Number.isInteger(y)).map(([i, x, y]) => ({ sprite: sprites[i].id, x, y })),
    };
  }
  return set;
}

/* ---------- App state ---------- */

const state = {
  sets: [], setId: null, spriteId: null, mode: 'draw',
  drawTool: 'pencil', worldTool: 'stamp', toolBeforePick: 'pencil',
  frame: 0,          // the frame being drawn
  playing: false,
  slot: 0,           // the palette slot picked last
  color: '#c2413b', previousColor: '#1f1b2e', hsv: hexToHsv('#c2413b'),
  options: { size: 1, smooth: false, filled: false, fillAll: false, mirrorX: false, mirrorY: false, grid: true, mapGrid: false, fingerDraws: true, onion: false, recolorMode: 'closest' },
  selection: null,   // { x, y, w, h, float, base }: float holds lifted pixels, base the sprite beneath them
  clipboard: null,   // { w, h, px }
};

const currentSet = () => state.sets.find(set => set.id === state.setId);
const spriteById = id => currentSet().sprites.find(sprite => sprite.id === id);
const currentPixels = () => currentSprite().frames[state.frame];
const currentPalette = () => currentSet().palettes.find(palette => palette.id === currentSet().paletteId);
const activeIndex = set => set.palettes.findIndex(palette => palette.id === set.paletteId);
const currentSprite = () => spriteById(state.spriteId) ?? currentSet().sprites[0];

class History {
  past = [];
  future = [];
  record(snapshot) {
    this.past.push(snapshot);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
  }
  step(from, to, current) {
    if (!from.length) return null;
    to.push(current);
    return from.pop();
  }
  undo(current) { return this.step(this.past, this.future, current); }
  redo(current) { return this.step(this.future, this.past, current); }
}

/** Each set has two undo histories, one per view, so undoing a map edit never alters a drawing. */
const histories = new Map();
function historyFor(mode) {
  if (!histories.has(state.setId)) histories.set(state.setId, { draw: new History(), world: new History() });
  return histories.get(state.setId)[mode];
}

function snapshot(mode) {
  const { sprites, palettes, paletteId, world } = currentSet();
  return mode === 'draw' ? { sprites, palettes, paletteId, spriteId: state.spriteId, frame: state.frame } : { world };
}

function selectSprite(id) {
  Object.assign(state, { spriteId: id, frame: 0, playing: false, selection: null });
}

function selectFrame(frame) {
  Object.assign(state, { frame, playing: false, selection: null });
  refresh();
}

function editSet(mode, patch, spriteId = state.spriteId) {
  historyFor(mode).record(snapshot(mode));
  Object.assign(currentSet(), patch);
  state.playing = false;
  if (spriteId !== state.spriteId) selectSprite(spriteId);
  refresh();
}

function editSprite(patch, id = currentSprite().id) {
  editSet('draw', { sprites: currentSet().sprites.map(sprite => sprite.id === id ? { ...sprite, ...patch } : sprite) });
}

function commitPixels(px, { keepFloat = false } = {}) {
  if (!keepFloat && state.selection) Object.assign(state.selection, { float: null, base: null });
  if (samePixels(px, currentPixels())) refresh();
  else editSprite({ frames: currentSprite().frames.with(state.frame, px) });
}

function timeTravel(direction) {
  drawing.cancel();
  mapping.cancel();
  const restored = historyFor(state.mode)[direction](snapshot(state.mode));
  if (!restored) return;
  const { spriteId = state.spriteId, frame = state.frame, ...patch } = restored;
  Object.assign(currentSet(), patch);
  selectSprite(spriteId);
  state.frame = frame;
  refresh();
}

function openSet(set) {
  state.setId = set.id;
  selectSprite(set.sprites[0].id);
  walker.reset();
  refresh();
}

function addSet(set) {
  set.name = uniqueName(set.name, new Set(state.sets.map(s => s.name)));
  state.sets.push(set);
  openSet(set);
}

/* ---------- Saving in this browser ---------- */

const saver = {
  timer: 0,
  pack() {
    const { mode, color, previousColor, options } = state;
    return { sets: state.sets.map(serializeSet), set: state.sets.indexOf(currentSet()), sprite: currentSet().sprites.indexOf(currentSprite()), mode, color, previousColor, options };
  },
  unpack(data) {
    const sets = data.sets.map(parseSet);
    if (!sets.length) throw new Error('No sets saved.');
    const set = sets[data.set] ?? sets[0];
    Object.assign(state, { sets, setId: set.id, spriteId: (set.sprites[data.sprite] ?? set.sprites[0]).id, mode: data.mode === 'world' ? 'world' : 'draw' });
    Object.assign(state.options, data.options);
    state.previousColor = parseHex(data.previousColor ?? '') ?? state.previousColor;
    state.color = parseHex(data.color ?? '') ?? state.color;
    state.hsv = hexToHsv(state.color);
  },
  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 500);
  },
  save() {
    clearTimeout(this.timer);
    this.timer = 0;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.pack())); this.warned = false; }
    catch {
      if (!this.warned) toast("This browser can't save your work. Export the editable set to keep it.");
      this.warned = true;
    }
  },
  load() {
    try { return this.unpack(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch { /* nothing saved yet: open the starter set */ }
    const starter = starterSet();
    state.sets = [starter];
    state.setId = starter.id;
    state.spriteId = starter.sprites.find(sprite => sprite.name === 'Cottage').id;
  },
};
const starterData = () => JSON.parse($('starter').textContent);
const starterSet = () => parseSet(starterData());
const starterPalette = () => createPalette(...Object.values(starterData().palettes[0]));

/* ---------- Viewport: zoom and pan shared by both canvases ---------- */

class Viewport {
  constructor(canvas, { min, max, padding, onChange, width = 1, height = 1 }) {
    Object.assign(this, { canvas, min, max, padding, onChange, width, height, zoom: 1, x: 0, y: 0, viewWidth: 0, viewHeight: 0, dpr: 1, fitted: true });
    this.context = canvas.getContext('2d');
    new ResizeObserver(() => this.resize()).observe(canvas);
  }
  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    const first = !this.viewWidth;
    this.dpr = window.devicePixelRatio || 1;
    this.viewWidth = width;
    this.viewHeight = height;
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    if (first && this.padding === 0) this.fill();
    else if (this.fitted) this.fit();
    else this.settle();
    this.onChange(true);
  }
  setContent(width, height) {
    if (width === this.width && height === this.height) return;
    Object.assign(this, { width, height });
    this.fit();
  }
  /** Whole device pixels per sprite pixel keep the art even; small scales stay fractional. */
  crisp(zoom) {
    const scale = zoom * this.dpr;
    return (scale >= 3 ? Math.floor(scale) : scale) / this.dpr;
  }
  fit() {
    this.zoom = clamp(this.crisp(Math.min((this.viewWidth - this.padding * 2) / this.width, (this.viewHeight - this.padding * 2) / this.height)), this.min, this.max);
    this.center(this.width / 2, this.height / 2);
    this.fitted = true;
  }
  fill() {
    this.zoom = clamp(Math.ceil(Math.max(this.viewWidth / this.width, this.viewHeight / this.height)), 1, this.max);
    this.center(this.width * .4, this.height * .4);
  }
  center(x, y) {
    this.x = this.viewWidth / 2 - x * this.zoom;
    this.y = this.viewHeight / 2 - y * this.zoom;
    this.settle();
  }
  /** Keeps large content covering the view, and small content from leaving it. */
  settle() {
    const axis = (offset, view, content) => {
      const slack = view - content, room = Math.min(view, content) * .5;
      return this.padding === 0 ? (slack >= 0 ? slack / 2 : clamp(offset, slack, 0)) : clamp(offset, room - content, view - room);
    };
    this.x = axis(this.x, this.viewWidth, this.width * this.zoom);
    this.y = axis(this.y, this.viewHeight, this.height * this.zoom);
    this.fitted = false;
    this.onChange();
  }
  zoomTo(zoom, viewX = this.viewWidth / 2, viewY = this.viewHeight / 2) {
    const next = clamp(zoom, this.min, this.max), ratio = next / this.zoom;
    this.x = viewX - (viewX - this.x) * ratio;
    this.y = viewY - (viewY - this.y) * ratio;
    this.zoom = next;
    this.settle();
  }
  step(direction, viewX, viewY) {
    const next = this.zoom * (direction > 0 ? 1.3 : 1 / 1.3), whole = Math.round(next);
    this.zoomTo(next < 2 ? next : whole === Math.round(this.zoom) ? whole + direction : whole, viewX, viewY);
  }
  pan(dx, dy) {
    this.x += dx;
    this.y += dy;
    this.settle();
  }
  toContent(viewX, viewY) { return { x: (viewX - this.x) / this.zoom, y: (viewY - this.y) / this.zoom }; }
  /** Content rectangle in device pixels, snapped so edges stay sharp. */
  toDevice(x, y, w, h) {
    const scale = this.zoom * this.dpr, left = Math.round(this.x * this.dpr + x * scale), top = Math.round(this.y * this.dpr + y * scale);
    return [left, top, Math.round(this.x * this.dpr + (x + w) * scale) - left, Math.round(this.y * this.dpr + (y + h) * scale) - top];
  }
}

/* ---------- Pointer input: mouse, pen, fingers and gestures ---------- */

let spaceHeld = false, penSeen = false;

/** Turns raw pointer events into strokes (begin/extend/end/cancel/hover) and handles pan, pinch and tap gestures. */
class PointerInput {
  constructor(viewport, target) {
    Object.assign(this, { viewport, target, touches: new Map(), active: null, gesture: null });
    const canvas = viewport.canvas, on = (type, handler) => canvas.addEventListener(type, handler, { passive: false });
    on('touchstart', event => event.preventDefault());
    on('contextmenu', event => event.preventDefault());
    on('pointerdown', event => this.down(event));
    on('pointermove', event => this.move(event));
    on('pointerup', event => this.up(event));
    on('pointercancel', event => this.up(event, true));
    on('pointerleave', () => target.hover(null));
    on('wheel', event => this.wheel(event));
  }
  local(event) {
    const box = this.viewport.canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }
  content(event) {
    const point = this.local(event);
    return this.viewport.toContent(point.x, point.y);
  }
  down(event) {
    if (document.activeElement !== this.viewport.canvas) document.activeElement?.blur();
    this.viewport.canvas.setPointerCapture(event.pointerId);
    if (event.pointerType === 'pen' && !penSeen) {
      penSeen = true;
      state.options.fingerDraws = false;
      refreshControls();
    }
    if (event.pointerType === 'touch') {
      this.touches.set(event.pointerId, this.local(event));
      if (this.active?.type === 'pen') return;
      if (this.touches.size > 1) return this.beginGesture();
    }
    if (this.active || this.gesture) return;
    const pans = event.button === 1 || spaceHeld || this.target.pans() || (event.pointerType === 'touch' && !state.options.fingerDraws && !this.target.fingerAlways());
    this.active = { id: event.pointerId, type: event.pointerType, pans, last: this.local(event) };
    if (!pans) this.target.begin(this.content(event), event);
  }
  move(event) {
    if (this.touches.has(event.pointerId)) {
      const before = this.touches.get(event.pointerId), now = this.local(event);
      if (this.gesture) this.updateGesture(event.pointerId, before, now);
      this.touches.set(event.pointerId, now);
    }
    if (!this.active) { if (event.pointerType !== 'touch' && !this.gesture) this.target.hover(this.content(event)); return; }
    if (event.pointerId !== this.active.id) return;
    if (this.active.pans) {
      const now = this.local(event);
      this.viewport.pan(now.x - this.active.last.x, now.y - this.active.last.y);
      this.active.last = now;
      return;
    }
    const samples = event.getCoalescedEvents?.() ?? [];
    this.target.extend((samples.length ? samples : [event]).map(sample => this.content(sample)), event);
  }
  up(event, cancelled = false) {
    this.touches.delete(event.pointerId);
    if (this.gesture && !this.touches.size) this.endGesture();
    if (this.active?.id !== event.pointerId) return;
    const { pans } = this.active;
    this.active = null;
    if (!pans) cancelled ? this.target.cancel() : this.target.end();
    if (event.pointerType === 'touch') this.target.hover(null);
  }
  beginGesture() {
    if (this.active && !this.active.pans) this.target.cancel();
    this.active = null;
    this.gesture ??= { started: performance.now(), travel: 0, fingers: 0 };
    this.gesture.fingers = Math.max(this.gesture.fingers, this.touches.size);
  }
  updateGesture(id, before, now) {
    const others = [...this.touches].filter(([key]) => key !== id).map(([, point]) => point);
    this.gesture.travel += Math.hypot(now.x - before.x, now.y - before.y);
    if (!others.length) return;
    const anchor = others[0], middle = point => ({ x: (point.x + anchor.x) / 2, y: (point.y + anchor.y) / 2 });
    const from = middle(before), to = middle(now);
    this.viewport.pan(to.x - from.x, to.y - from.y);
    const spread = Math.hypot(before.x - anchor.x, before.y - anchor.y);
    if (spread > 20) this.viewport.zoomTo(this.viewport.zoom * Math.hypot(now.x - anchor.x, now.y - anchor.y) / spread, to.x, to.y);
  }
  endGesture() {
    const { started, travel, fingers } = this.gesture;
    this.gesture = null;
    if (performance.now() - started < 300 && travel < 16) timeTravel(fingers === 2 ? 'undo' : 'redo');
  }
  wheel(event) {
    event.preventDefault();
    const { x, y } = this.local(event);
    if (event.ctrlKey) return this.viewport.zoomTo(this.viewport.zoom * Math.exp(-event.deltaY / 120), x, y);
    const isMouseWheel = event.deltaMode === 1 || (!event.deltaX && Math.abs(event.deltaY) >= 60);
    if (isMouseWheel && !event.shiftKey) this.viewport.step(-Math.sign(event.deltaY), x, y);
    else this.viewport.pan(-event.deltaX, -event.deltaY);
  }
}

/* ---------- Drawing view ---------- */

const drawing = {
  stroke: null,
  hoverCell: null,

  pans: () => state.drawTool === 'hand',
  fingerAlways: () => false,

  size() {
    const { w, h } = currentSprite();
    return { width: w * TILE, height: h * TILE };
  },
  livePixels() { return this.stroke?.draft ?? currentPixels(); },

  begin(point, event) {
    // Touching the canvas during playback only stops it, so a stroke never lands on an unseen frame.
    if (state.playing) return selectFrame(state.frame);
    const cell = this.cellAt(point);
    const picks = event.altKey && state.drawTool !== 'select';
    const erases = event.button === 2 || event.button === 5 || (event.buttons & 32) > 0;
    const tool = picks ? 'pick' : erases && !['select', 'pick'].includes(state.drawTool) ? 'eraser' : state.drawTool;
    const base = currentPixels();
    this.stroke = { tool, temporary: picks, base, draft: base, start: cell, path: [cell], color: tool === 'eraser' ? 0 : hexToPixel(state.color) };
    if (tool === 'select') this.beginSelection(cell);
    if (tool === 'fill') this.fill(cell);
    else this.apply(cell, event);
    requestDraw();
  },
  extend(points, event) {
    if (!this.stroke) return;
    const { path, tool } = this.stroke;
    for (const point of points) {
      const cell = this.cellAt(point), last = path[path.length - 1];
      if (cell.x === last.x && cell.y === last.y) continue;
      for (const [x, y] of lineCells(last.x, last.y, cell.x, cell.y)) {
        const end = path[path.length - 1];
        if (x !== end.x || y !== end.y) path.push({ x, y });
      }
    }
    const cell = path[path.length - 1];
    this.hoverCell = cell;
    if (tool !== 'fill') this.apply(cell, event);
    requestDraw();
  },
  end() {
    const { stroke } = this;
    if (!stroke) return;
    this.stroke = null;
    if (stroke.tool === 'pick') {
      if (!stroke.temporary && state.drawTool === 'pick') state.drawTool = state.toolBeforePick;
      return refresh();
    }
    if (stroke.tool !== 'select') return commitPixels(stroke.draft);
    if (stroke.moving) return commitPixels(stroke.draft, { keepFloat: true });
    if (stroke.path.length === 1) state.selection = null;
    refresh();
  },
  cancel() {
    if (this.stroke?.tool === 'select') state.selection = null;
    this.stroke = null;
    requestDraw();
  },
  hover(point) {
    this.hoverCell = point && this.cellAt(point);
    requestDraw();
  },
  cellAt: ({ x, y }) => ({ x: Math.floor(x), y: Math.floor(y) }),

  apply(cell, event) {
    const { stroke } = this, { width, height } = this.size();
    if (stroke.tool === 'select') return this.updateSelection(cell);
    if (stroke.tool === 'pick') {
      const pixel = cell.x >= 0 && cell.y >= 0 && cell.x < width && cell.y < height ? stroke.base[cell.y * width + cell.x] : 0;
      if (pixel) setColor(pixelToHex(pixel));
      return;
    }
    stroke.draft = stroke.base.slice();
    let { x, y } = cell;
    if (event?.shiftKey && ['rect', 'ellipse'].includes(stroke.tool)) {
      const side = Math.max(Math.abs(x - stroke.start.x), Math.abs(y - stroke.start.y));
      x = stroke.start.x + (x < stroke.start.x ? -side : side);
      y = stroke.start.y + (y < stroke.start.y ? -side : side);
    }
    if (stroke.tool === 'line') for (const [px, py] of lineCells(stroke.start.x, stroke.start.y, x, y)) this.plotBrush(px, py);
    else if (stroke.tool === 'rect' || stroke.tool === 'ellipse') this.plotShape(stroke.start.x, stroke.start.y, x, y);
    else for (const point of this.brushPath()) this.plotBrush(point.x, point.y);
  },
  /** With smoothing on, drops the middle pixel of every L-shaped corner. */
  brushPath() {
    const { path, tool } = this.stroke;
    if (!state.options.smooth || state.options.size > 1 || tool !== 'pencil') return path;
    const kept = [];
    path.forEach((point, i) => {
      const before = kept[kept.length - 1], after = path[i + 1];
      const isCorner = before && after && Math.abs(before.x - after.x) === 1 && Math.abs(before.y - after.y) === 1 && (point.x === before.x || point.y === before.y);
      if (!isCorner) kept.push(point);
    });
    return kept;
  },
  plotBrush(x, y) {
    const { size } = state.options, offset = Math.floor((size - 1) / 2);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) this.plot(x - offset + i, y - offset + j);
  },
  plotShape(x0, y0, x1, y1) {
    const left = Math.min(x0, x1), right = Math.max(x0, x1), top = Math.min(y0, y1), bottom = Math.max(y0, y1);
    const rx = (right - left + 1) / 2, ry = (bottom - top + 1) / 2;
    const inside = this.stroke.tool === 'rect'
      ? (x, y) => x >= left && x <= right && y >= top && y <= bottom
      : (x, y) => ((x + .5 - left - rx) / rx) ** 2 + ((y + .5 - top - ry) / ry) ** 2 <= 1;
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const isEdge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      if (inside(x, y) && (state.options.filled || isEdge)) this.plot(x, y);
    }
  },
  plot(x, y) {
    const { width, height } = this.size(), { mirrorX, mirrorY } = state.options, { draft, color } = this.stroke;
    for (const px of mirrorX ? [x, width - 1 - x] : [x]) for (const py of mirrorY ? [y, height - 1 - y] : [y]) {
      if (this.isEditable(px, py)) draft[py * width + px] = color;
    }
  },
  isEditable(x, y) {
    const { width, height } = this.size(), area = state.selection;
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return !area || (x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h);
  },
  fill({ x, y }) {
    if (!this.isEditable(x, y)) return;
    const { width, height } = this.size(), { base, color } = this.stroke, draft = base.slice(), from = base[y * width + x];
    const matches = i => base[i] === from && this.isEditable(i % width, Math.floor(i / width));
    if (state.options.fillAll) base.forEach((_, i) => { if (matches(i)) draft[i] = color; });
    else floodFill(width, height, x, y, matches, i => { draft[i] = color; });
    this.stroke.draft = draft;
  },

  beginSelection(cell) {
    const area = state.selection;
    if (area && this.isEditable(cell.x, cell.y)) this.stroke.grab = { x: cell.x - area.x, y: cell.y - area.y };
    else state.selection = null;
  },
  updateSelection(cell) {
    const { stroke } = this;
    if (stroke.grab) {
      if (stroke.path.length > 1) {
        stroke.moving = true;
        stroke.draft = this.placeSelection(cell.x - stroke.grab.x, cell.y - stroke.grab.y);
      }
      return;
    }
    if (stroke.path.length < 2) return;
    const { width, height } = this.size(), limit = (value, max) => clamp(value, 0, max - 1);
    const x0 = limit(Math.min(stroke.start.x, cell.x), width), x1 = limit(Math.max(stroke.start.x, cell.x), width);
    const y0 = limit(Math.min(stroke.start.y, cell.y), height), y1 = limit(Math.max(stroke.start.y, cell.y), height);
    state.selection = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, float: null, base: null };
  },
  liftSelection() {
    const area = state.selection, { width, height } = this.size(), px = currentPixels();
    if (area.float) return;
    area.float = cropPixels(px, width, height, area.x, area.y, area.w, area.h);
    area.base = this.withoutSelection(px);
  },
  withoutSelection(px) {
    const { width } = this.size();
    return px.map((value, i) => this.isEditable(i % width, Math.floor(i / width)) ? 0 : value);
  },
  /** Moves the lifted pixels and returns the sprite with them merged in. */
  placeSelection(x, y) {
    this.liftSelection();
    const area = state.selection, { width, height } = this.size(), out = area.base.slice();
    Object.assign(area, { x, y });
    area.float.forEach((value, i) => {
      const px = x + i % area.w, py = y + Math.floor(i / area.w);
      if (value && px >= 0 && py >= 0 && px < width && py < height) out[py * width + px] = value;
    });
    return out;
  },
  /** Moves the selection, or shifts the whole sprite with wrap-around. */
  nudge(dx, dy) {
    const area = state.selection, { width, height } = this.size(), px = currentPixels();
    if (area) return commitPixels(this.placeSelection(area.x + dx, area.y + dy), { keepFloat: true });
    const out = new Uint32Array(px.length);
    px.forEach((value, i) => { out[((Math.floor(i / width) + dy + height) % height) * width + (i % width + dx + width) % width] = value; });
    commitPixels(out);
  },
  transform(kind) {
    const area = state.selection, sprite = currentSprite(), { width, height } = this.size();
    if (!area) {
      // Turning a sprite that isn't square changes its size, so every frame has to turn with it.
      if (kind === 'rotate' && width !== height) return editSprite({ w: sprite.h, h: sprite.w, frames: sprite.frames.map(px => transformPixels(px, width, height, kind)) });
      return commitPixels(transformPixels(currentPixels(), width, height, kind));
    }
    this.liftSelection();
    area.float = transformPixels(area.float, area.w, area.h, kind);
    let { x, y } = area;
    if (kind === 'rotate') {
      x += Math.trunc((area.w - area.h) / 2);
      y += Math.trunc((area.h - area.w) / 2);
      [area.w, area.h] = [area.h, area.w];
    }
    commitPixels(this.placeSelection(x, y), { keepFloat: true });
  },
  copy() {
    const area = state.selection, { width, height } = this.size();
    if (area) state.clipboard = { w: area.w, h: area.h, px: area.float ?? cropPixels(currentPixels(), width, height, area.x, area.y, area.w, area.h) };
    refreshControls();
  },
  paste() {
    if (!state.clipboard) return;
    const { w, h, px } = state.clipboard, { width, height } = this.size();
    const x = Math.max(0, Math.floor((width - w) / 2)), y = Math.max(0, Math.floor((height - h) / 2));
    state.drawTool = 'select';
    state.selection = { x, y, w, h, float: px, base: currentPixels() };
    commitPixels(this.placeSelection(x, y), { keepFloat: true });
  },
  selectAll() {
    const { width, height } = this.size();
    state.drawTool = 'select';
    state.selection = { x: 0, y: 0, w: width, h: height, float: null, base: null };
    refresh();
  },

  render() {
    const view = drawView, { context: ctx, dpr } = view, { width, height } = this.size(), dark = isDark();
    view.setContent(width, height);
    const [left, top, w, h] = view.toDevice(0, 0, width, height), scale = view.zoom * dpr;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, view.canvas.width, view.canvas.height);
    ctx.drawImage(checkerboard(width, height, dark), left, top, w, h);
    const sprite = currentSprite(), count = sprite.frames.length;
    if (state.playing) return ctx.drawImage(spriteCanvas(sprite, animator.frame), left, top, w, h);
    if (state.options.onion && count > 1) {
      ctx.globalAlpha = .35;
      ctx.drawImage(spriteCanvas(sprite, (state.frame + count - 1) % count), left, top, w, h);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(this.stroke ? pixelsToCanvas(this.livePixels(), width, height) : spriteCanvas(sprite, state.frame), left, top, w, h);
    if (state.options.grid) {
      if (scale >= 6) strokeGrid(view, width, height, 1, '#80808040');
      strokeGrid(view, width, height, TILE, dark ? '#ffffff90' : '#00000070');
    }
    const axis = Math.max(2, Math.round(2 * dpr));
    ctx.fillStyle = themeColor();
    if (state.options.mirrorX) ctx.fillRect(left + w / 2 - axis / 2, top - 8 * dpr, axis, h + 16 * dpr);
    if (state.options.mirrorY) ctx.fillRect(left - 8 * dpr, top + h / 2 - axis / 2, w + 16 * dpr, axis);
    if (state.selection) strokeMarquee(view, state.selection);
    this.renderCursor(view);
  },
  renderCursor(view) {
    const cell = this.hoverCell, tool = state.drawTool;
    if (!cell || tool === 'hand' || tool === 'select') return;
    const size = ['pencil', 'eraser', 'line'].includes(tool) ? state.options.size : 1, offset = Math.floor((size - 1) / 2);
    const [x, y, w, h] = view.toDevice(cell.x - offset, cell.y - offset, size, size), { context: ctx } = view;
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#000';
    ctx.strokeRect(x - .5, y - .5, w + 1, h + 1);
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
  },
};

/* ---------- World view ---------- */

const footprintCache = new WeakMap();
/** The part of an object that touches the ground: the drawn width of its bottom ten pixel rows. */
function footprint(sprite) {
  if (!footprintCache.has(sprite)) {
    const width = sprite.w * TILE, height = sprite.h * TILE, rows = 10;
    let left = width, right = 0;
    for (let y = height - rows; y < height; y++) for (let x = 0; x < width; x++) {
      if (sprite.frames[0][y * width + x]) { left = Math.min(left, x); right = Math.max(right, x + 1); }
    }
    footprintCache.set(sprite, left < right ? { x: left, y: height - rows, w: right - left, h: rows } : null);
  }
  return footprintCache.get(sprite);
}

const mapping = {
  stroke: null,
  hoverCell: null,
  ground: makeCanvas(MAP_PX, MAP_PX),
  scene: makeCanvas(MAP_PX, MAP_PX),
  groundKey: [],
  time: 0,   // animation clock in milliseconds; it only runs in Walk mode

  pans: () => state.worldTool === 'hand',
  fingerAlways: () => state.worldTool === 'walk',
  world() { return this.stroke?.draft ?? currentSet().world; },
  cellAt: ({ x, y }) => ({ x: Math.floor(x / TILE), y: Math.floor(y / TILE) }),
  isInside: ({ x, y }) => x >= 0 && y >= 0 && x < MAP && y < MAP,

  begin(point, event) {
    if (state.worldTool === 'walk') { walker.target = point; return; }
    const cell = this.cellAt(point), { world } = currentSet();
    const tool = event.button === 2 ? 'eraser' : event.altKey ? 'pick' : state.worldTool;
    this.stroke = { tool, last: cell, placed: [], draft: { ground: [...world.ground], objects: [...world.objects] }, changed: false };
    this.stroke.layer = this.objectAt(cell) ? 'objects' : 'ground';
    this.apply(cell);
    this.hoverCell = cell;
    requestDraw();
  },
  extend(points) {
    if (state.worldTool === 'walk') { walker.target = points[points.length - 1]; return; }
    if (!this.stroke) return;
    for (const point of points) {
      const cell = this.cellAt(point), { last } = this.stroke;
      if (cell.x === last.x && cell.y === last.y) continue;
      if (this.stroke.tool !== 'fill') for (const [x, y] of lineCells(last.x, last.y, cell.x, cell.y)) this.apply({ x, y });
      this.stroke.last = this.hoverCell = cell;
    }
    requestDraw();
  },
  end() {
    walker.target = null;
    const { stroke } = this;
    this.stroke = null;
    if (!stroke) return;
    if (stroke.picked) { selectSprite(stroke.picked); if (state.worldTool === 'pick') state.worldTool = 'stamp'; return refresh(); }
    if (stroke.changed) editSet('world', { world: stroke.draft });
    else requestDraw();
  },
  cancel() {
    walker.target = null;
    this.stroke = null;
    requestDraw();
  },
  hover(point) {
    this.hoverCell = point && this.cellAt(point);
    requestDraw();
  },

  apply(cell) {
    const { stroke } = this, sprite = currentSprite(), index = cell.y * MAP + cell.x;
    if (!this.isInside(cell)) return;
    if (stroke.tool === 'pick') stroke.picked = this.objectAt(cell)?.sprite ?? (spriteById(this.world().ground[index]) && this.world().ground[index]);
    else if (stroke.tool === 'eraser') this.erase(cell, index);
    else if (stroke.tool === 'fill') this.fillGround(cell, index, sprite);
    else if (sprite.layer === 'ground') this.setGround(index, sprite.id);
    else this.placeObject(cell, sprite);
  },
  setGround(index, id) {
    const { ground } = this.stroke.draft;
    if (ground[index] === id) return;
    ground[index] = id;
    this.stroke.changed = true;
  },
  /** The pointer marks the middle of an object's bottom row, so tall objects stay visible above a finger. */
  anchorFor: (cell, { w, h }) => ({ x: clamp(cell.x - Math.floor((w - 1) / 2), 0, MAP - w), y: clamp(cell.y - h + 1, 0, MAP - h) }),
  placeObject(cell, sprite) {
    const { stroke } = this, { x, y } = this.anchorFor(cell, sprite), { w, h, id } = sprite;
    if (stroke.placed.some(p => x < p.x + w && p.x < x + w && y < p.y + h && p.y < y + h)) return;
    stroke.placed.push({ x, y });
    const covers = o => { const other = spriteById(o.sprite); return other && o.x === x && o.y + other.h === y + h && other.w === w; };
    stroke.draft.objects = [...stroke.draft.objects.filter(o => !covers(o)), { sprite: id, x, y }];
    stroke.changed = true;
  },
  erase(cell, index) {
    if (this.stroke.layer === 'ground') return this.setGround(index, null);
    const target = this.objectAt(cell);
    if (!target) return;
    this.stroke.draft.objects = this.stroke.draft.objects.filter(o => o !== target);
    this.stroke.changed = true;
  },
  fillGround({ x, y }, index, sprite) {
    if (sprite.layer !== 'ground') return toast('Fill works with ground sprites. Pick one below first.');
    const before = [...this.stroke.draft.ground], from = before[index];
    floodFill(MAP, MAP, x, y, i => before[i] === from, i => this.setGround(i, sprite.id));
  },
  sortedObjects() {
    return this.world().objects.flatMap(o => { const sprite = spriteById(o.sprite); return sprite ? [{ o, sprite, depth: (o.y + sprite.h) * TILE }] : []; }).sort((a, b) => a.depth - b.depth);
  },
  objectAt(cell) {
    return this.sortedObjects().reverse().find(({ o, sprite }) => {
      const x = cell.x - o.x, y = cell.y - o.y;
      return x >= 0 && y >= 0 && x < sprite.w && y < sprite.h && cropPixels(sprite.frames[0], sprite.w * TILE, sprite.h * TILE, x * TILE, y * TILE, TILE, TILE).some(Boolean);
    })?.o;
  },
  isBlocked(x, y, w, h) {
    if (x < 0 || y < 0 || x + w > MAP_PX || y + h > MAP_PX) return true;
    const { ground, objects } = this.world();
    for (let ty = Math.floor(y / TILE); ty * TILE < y + h; ty++) for (let tx = Math.floor(x / TILE); tx * TILE < x + w; tx++) {
      if (spriteById(ground[ty * MAP + tx])?.solid) return true;
    }
    return objects.some(o => {
      const sprite = spriteById(o.sprite), area = sprite?.solid && footprint(sprite);
      if (!area) return false;
      const ax = o.x * TILE + area.x, ay = o.y * TILE + area.y;
      return x < ax + area.w && ax < x + w && y < ay + area.h && ay < y + h;
    });
  },

  /** Changes whenever a moving sprite of the given kind reaches its next frame. */
  phase(filter = () => true) {
    return currentSet().sprites.filter(sprite => sprite.frames.length > 1 && filter(sprite)).map(sprite => frameAt(sprite, this.time)).join();
  },
  image(sprite) { return spriteCanvas(sprite, frameAt(sprite, this.time)); },

  /** Ground is redrawn only when it changes; larger ground sprites repeat on a fixed grid. */
  renderGround() {
    const { ground } = this.world(), { sprites } = currentSet(), dirty = this.stroke?.changed, key = [ground, sprites, this.phase(sprite => sprite.layer === 'ground')];
    if (!dirty && key.every((value, i) => value === this.groundKey[i])) return;
    this.groundKey = dirty ? [] : key;
    const ctx = this.ground.getContext('2d');
    ctx.drawImage(checkerboard(MAP_PX, MAP_PX, isDark()), 0, 0);
    const lookup = new Map(sprites.map(sprite => [sprite.id, sprite]));
    ground.forEach((id, i) => {
      const sprite = lookup.get(id), x = i % MAP, y = Math.floor(i / MAP);
      if (sprite) ctx.drawImage(this.image(sprite), x % sprite.w * TILE, y % sprite.h * TILE, TILE, TILE, x * TILE, y * TILE, TILE, TILE);
    });
  },
  render() {
    const view = worldView, { context: ctx } = view, scene = this.scene.getContext('2d');
    this.renderGround();
    scene.drawImage(this.ground, 0, 0);
    const items = this.sortedObjects().map(({ o, sprite, depth }) => ({ depth, draw: () => scene.drawImage(this.image(sprite), o.x * TILE, o.y * TILE) }));
    if (state.worldTool === 'walk') items.push({ depth: walker.y, draw: () => walker.render(scene) });
    items.sort((a, b) => a.depth - b.depth).forEach(item => item.draw());
    ctx.clearRect(0, 0, view.canvas.width, view.canvas.height);
    ctx.imageSmoothingEnabled = view.zoom * view.dpr < 1;
    ctx.drawImage(this.scene, ...view.toDevice(0, 0, MAP_PX, MAP_PX));
    if (state.options.mapGrid) strokeGrid(view, MAP_PX, MAP_PX, TILE, '#00000050');
    this.renderCursor(view);
  },
  renderCursor(view) {
    const cell = this.hoverCell, tool = state.worldTool;
    if (!cell || !this.isInside(cell) || tool === 'hand' || tool === 'walk') return;
    const sprite = currentSprite(), { context: ctx } = view;
    let area = { ...cell, w: 1, h: 1 };
    if (tool === 'stamp' && !this.stroke) {
      ctx.globalAlpha = .7;
      if (sprite.layer === 'object') {
        area = { ...this.anchorFor(cell, sprite), w: sprite.w, h: sprite.h };
        ctx.drawImage(spriteCanvas(sprite), ...view.toDevice(area.x * TILE, area.y * TILE, area.w * TILE, area.h * TILE));
      } else ctx.drawImage(spriteCanvas(sprite), cell.x % sprite.w * TILE, cell.y % sprite.h * TILE, TILE, TILE, ...view.toDevice(cell.x * TILE, cell.y * TILE, TILE, TILE));
      ctx.globalAlpha = 1;
    }
    strokeMarquee(view, { x: area.x * TILE, y: area.y * TILE, w: area.w * TILE, h: area.h * TILE }, false);
  },
};

/** The character you steer in Walk mode. x and y are the point between its feet. */
const walker = {
  x: null, y: null, target: null, spriteId: null, facingLeft: false, stride: 0, walkTime: 0, lastPhase: '', keys: new Set(), lastTime: 0,
  speed: 72, body: { w: 10, h: 5 },

  reset() { Object.assign(this, { x: null, y: null, target: null, spriteId: null }); },
  sprite() {
    const { sprites } = currentSet();
    return spriteById(this.spriteId) ?? sprites.find(s => s.layer === 'object' && !s.solid) ?? currentSprite();
  },
  isBlockedAt(x, y) { return mapping.isBlocked(x - this.body.w / 2, y - this.body.h, this.body.w, this.body.h); },
  start() {
    if (this.x === null) this.spawn();
    if (worldView.zoom < 2) worldView.zoom = 3;
    this.lastTime = performance.now();
    this.follow();
    requestAnimationFrame(time => this.tick(time));
  },
  /** Starts at the open tile nearest to the middle of the view. */
  spawn() {
    const middle = worldView.toContent(worldView.viewWidth / 2, worldView.viewHeight / 2);
    const spots = Array.from({ length: MAP * MAP }, (_, i) => ({ x: (i % MAP + .5) * TILE, y: (Math.floor(i / MAP) + 1) * TILE - 2 }));
    const distance = spot => Math.hypot(spot.x - middle.x, spot.y - middle.y);
    spots.sort((a, b) => distance(a) - distance(b));
    const { x, y } = spots.find(spot => !this.isBlockedAt(spot.x, spot.y)) ?? spots[0];
    Object.assign(this, { x, y });
  },
  direction() {
    const held = (...names) => names.some(name => this.keys.has(name)) ? 1 : 0;
    let dx = held('arrowright', 'd') - held('arrowleft', 'a'), dy = held('arrowdown', 's') - held('arrowup', 'w');
    if (!dx && !dy && this.target) { dx = this.target.x - this.x; dy = this.target.y - this.y; if (Math.hypot(dx, dy) < 3) return null; }
    const length = Math.hypot(dx, dy);
    return length ? { x: dx / length, y: dy / length } : null;
  },
  tick(time) {
    if (state.mode !== 'world' || state.worldTool !== 'walk') {
      mapping.time = 0;
      return requestDraw();
    }
    const step = this.speed * Math.min(.05, (time - this.lastTime) / 1000), direction = this.direction();
    mapping.time += Math.min(50, Math.max(0, time - this.lastTime));
    const phase = mapping.phase();
    if (phase !== this.lastPhase) requestDraw();
    this.lastPhase = phase;
    if (direction) {
      // A walk starts on the second frame, so the first step shows at once.
      if (!this.stride) this.walkTime = 1000 / this.sprite().fps;
      this.walkTime += Math.min(50, Math.max(0, time - this.lastTime));
      const stuck = this.isBlockedAt(this.x, this.y), x = this.x + direction.x * step, y = this.y + direction.y * step;
      if (stuck || !this.isBlockedAt(x, this.y)) this.x = clamp(x, 5, MAP_PX - 5);
      if (stuck || !this.isBlockedAt(this.x, y)) this.y = clamp(y, 5, MAP_PX);
      if (Math.abs(direction.x) > .2) this.facingLeft = direction.x < 0;
      this.stride += step;
      this.follow();
    } else if (this.stride) { this.stride = 0; requestDraw(); }
    this.lastTime = time;
    requestAnimationFrame(next => this.tick(next));
  },
  follow() {
    const held = this.target && worldView.toContent(0, 0);
    worldView.center(Math.round(this.x), Math.round(this.y));
    if (held) { const now = worldView.toContent(0, 0); this.target.x += now.x - held.x; this.target.y += now.y - held.y; }
  },
  render(ctx) {
    const sprite = this.sprite(), width = sprite.w * TILE, height = sprite.h * TILE, isAnimated = sprite.frames.length > 1;
    const frame = this.stride ? frameAt(sprite, this.walkTime) : 0, bounce = isAnimated ? 0 : Math.floor(this.stride / 7) % 2;
    ctx.save();
    ctx.translate(Math.round(this.x), Math.round(this.y) - height + 1 - bounce);
    if (this.facingLeft) ctx.scale(-1, 1);
    ctx.drawImage(spriteCanvas(sprite, frame), -width / 2, 0);
    ctx.restore();
  },
};

/* ---------- Playback in the Draw view: the preview loops, and Play also runs the canvas ---------- */

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const animator = {
  frame: 0, running: false,

  isNeeded: () => state.mode === 'draw' && currentSprite().frames.length > 1 && (state.playing || !reducedMotion.matches),
  wake() {
    if (!this.isNeeded()) { this.frame = state.frame; return; }
    if (this.running) return;
    this.running = true;
    requestAnimationFrame(time => this.tick(time));
  },
  tick(time) {
    this.running = this.isNeeded();
    if (!this.running) return requestDraw();
    const frame = frameAt(currentSprite(), time);
    if (frame !== this.frame) {
      this.frame = frame;
      if (state.playing) requestDraw(); else renderPreview();
    }
    requestAnimationFrame(next => this.tick(next));
  },
};

/* ---------- Canvas drawing helpers ---------- */

const isDark = () => getComputedStyle(document.documentElement).colorScheme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
const themeColor = () => getComputedStyle($('strip').firstElementChild).color;

const checkers = new Map();
function checkerboard(width, height, dark) {
  const key = `${width}x${height}${dark}`;
  if (!checkers.has(key)) {
    const canvas = makeCanvas(width, height), ctx = canvas.getContext('2d'), square = 4;
    ctx.fillStyle = dark ? '#3a3b3e' : '#fbfbfb';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = dark ? '#434447' : '#ebebeb';
    for (let y = 0; y < height; y += square) for (let x = y / square % 2 * square; x < width; x += square * 2) ctx.fillRect(x, y, square, square);
    checkers.set(key, canvas);
  }
  return checkers.get(key);
}

function strokeGrid(view, width, height, step, color) {
  const { context: ctx } = view, [left, top, w, h] = view.toDevice(0, 0, width, height);
  ctx.fillStyle = color;
  for (let x = 0; x <= width; x += step) ctx.fillRect(view.toDevice(x, 0, 0, 0)[0], top, 1, h);
  for (let y = 0; y <= height; y += step) ctx.fillRect(left, view.toDevice(0, y, 0, 0)[1], w, 1);
}

function strokeMarquee(view, { x, y, w, h }, dashed = true) {
  const { context: ctx, dpr } = view, box = view.toDevice(x, y, w, h);
  ctx.lineWidth = Math.max(1, Math.round(1.5 * dpr));
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(...box);
  ctx.strokeStyle = '#000';
  ctx.setLineDash(dashed ? [5 * dpr, 5 * dpr] : [1, 3 * dpr]);
  ctx.strokeRect(...box);
  ctx.setLineDash([]);
}

/** Ground sprites are shown tiled; objects stand on the map's most common ground. */
function renderPreview() {
  const sprite = currentSprite(), isGround = sprite.layer === 'ground', canvas = $('preview'), ctx = canvas.getContext('2d');
  const side = isGround ? Math.max(sprite.w, sprite.h) * 3 : Math.max(sprite.w, sprite.h) + 1;
  canvas.width = canvas.height = side * TILE;
  const frame = animator.running ? Math.min(animator.frame, sprite.frames.length - 1) : state.frame;
  const live = drawing.stroke && frame === state.frame ? pixelsToCanvas(drawing.livePixels(), sprite.w * TILE, sprite.h * TILE) : spriteCanvas(sprite, frame);
  const base = isGround ? sprite : commonGround();
  if (base) {
    const image = isGround ? live : spriteCanvas(base);
    for (let y = 0; y < side; y += base.h) for (let x = 0; x < side; x += base.w) ctx.drawImage(image, x * TILE, y * TILE);
  }
  if (!isGround) ctx.drawImage(live, Math.floor((side - sprite.w) * TILE / 2), Math.floor((side - sprite.h) * TILE / 2));
}

function commonGround() {
  const counts = new Map();
  for (const id of currentSet().world.ground) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  const [id] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return spriteById(id) ?? currentSet().sprites.find(sprite => sprite.layer === 'ground');
}

/* ---------- Interface ---------- */

let drawRequested = false;
function requestDraw() {
  if (drawRequested) return;
  drawRequested = true;
  requestAnimationFrame(renderCanvases);
}
function renderCanvases() {
  drawRequested = false;
  const view = activeView();
  if (!view.viewWidth) return;
  if (state.mode === 'draw') { drawing.render(); renderPreview(); } else mapping.render();
  $('zoomLabel').textContent = `${Number(view.zoom.toFixed(1))}×`;
  const cell = (state.mode === 'draw' ? drawing : mapping).hoverCell, limit = state.mode === 'draw' ? drawing.size() : { width: MAP, height: MAP };
  $('coords').textContent = cell && cell.x >= 0 && cell.y >= 0 && cell.x < limit.width && cell.y < limit.height ? `${cell.x}, ${cell.y}` : '';
}
const activeView = () => state.mode === 'draw' ? drawView : worldView;

/** Call after any change to sets, sprites or the map. */
function refresh() {
  if (!spriteById(state.spriteId)) selectSprite(currentSet().sprites[0].id);
  state.frame = Math.min(state.frame, currentSprite().frames.length - 1);
  renderSprites();
  renderFrames();
  renderPalette();
  renderSpriteDetails();
  refreshControls();
  saver.schedule();
}

function refreshControls() {
  const { mode, options } = state, tool = mode === 'draw' ? state.drawTool : state.worldTool, history = historyFor(mode);
  $('app').dataset.mode = mode;
  $$('[data-view]').forEach(el => { el.hidden = el.dataset.view !== mode; });
  $$('[data-tools]').forEach(el => { el.hidden = !el.dataset.tools.split(' ').includes(state.drawTool); });
  $$('[data-action=mode]').forEach(el => el.setAttribute('aria-pressed', el.dataset.arg === mode));
  $$('[data-action=tool]').forEach(el => el.setAttribute('aria-pressed', el.dataset.arg === tool));
  $$('[data-key]').forEach(el => el.setAttribute('aria-pressed', el.dataset.value ? el.dataset.value === String(options[el.dataset.key]) : options[el.dataset.key]));
  $$('[data-needs]').forEach(el => { el.disabled = !state[el.dataset.needs]; });
  $('undo').disabled = !history.past.length;
  $('redo').disabled = !history.future.length;
  $('setButton').firstElementChild.textContent = currentSet().name;
  $('fingerDraws').checked = options.fingerDraws;
  $$('.view canvas').forEach(el => el.classList.toggle('pan', tool === 'hand' || tool === 'walk'));
  $('worldHint').textContent = {
    stamp: currentSprite().layer === 'ground' ? `Drag to paint ${currentSprite().name}` : `Tap to place ${currentSprite().name}`,
    eraser: 'Erases objects first, then the ground', fill: 'Tap to fill an area with the selected ground', pick: 'Tap the map to select a sprite from it',
    hand: 'Drag to move the map', walk: 'Arrow keys, WASD, or hold on the map to walk. Tap a sprite below to walk as it.',
  }[state.worldTool];
  const isAnimated = currentSprite().frames.length > 1;
  $('play').disabled = !isAnimated;
  $('play').querySelector('use').setAttribute('href', state.playing ? '#i-stop' : '#i-play');
  $('play').title = state.playing ? 'Stop' : isAnimated ? 'Play the animation (T)' : 'Add a frame to play an animation';
  $('play').setAttribute('aria-label', $('play').title);
  animator.wake();
  requestDraw();
}

/** The strip of numbered frames under the canvas. */
function renderFrames() {
  const sprite = currentSprite(), { frames, fps } = sprite;
  $('frames').replaceChildren(...frames.map((_, i) => {
    const button = document.createElement('button'), source = spriteCanvas(sprite, i), image = makeCanvas(source.width, source.height), scale = 36 / (Math.max(sprite.w, sprite.h) * TILE), number = document.createElement('small');
    image.getContext('2d').drawImage(source, 0, 0);
    image.style.cssText = `width:${source.width * scale}px;height:${source.height * scale}px`;
    number.textContent = i + 1;
    button.title = `Frame ${i + 1}`;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', i === state.frame);
    Object.assign(button.dataset, { action: 'frame', arg: i });
    button.append(image, number);
    return button;
  }));
  $('addFrame').disabled = frames.length >= MAX_FRAMES;
  $('addFrame').title = frames.length >= MAX_FRAMES ? `${MAX_FRAMES} frames is the maximum` : 'Add a frame: starts as a copy of this one (F)';
  $('frameMenuButton').querySelector('span').textContent = `${fps} fps`;
  $('fps').value = fps;
  $('fpsText').textContent = `Speed: ${plural(fps, 'frame')} per second`;
  $('frameEarlier').disabled = state.frame === 0;
  $('frameLater').disabled = state.frame === frames.length - 1;
  $('deleteFrame').disabled = frames.length === 1;
}

let renderedSprites = null, renderedSpriteId = null;
function renderSprites() {
  const { sprites } = currentSet(), list = $('sprites');
  if (renderedSprites !== sprites) {
    list.replaceChildren(...sprites.map(sprite => {
      const button = document.createElement('button'), source = spriteCanvas(sprite), image = makeCanvas(source.width, source.height), label = document.createElement('span');
      image.getContext('2d').drawImage(source, 0, 0);
      const scale = 48 / (Math.max(sprite.w, sprite.h) * TILE);
      image.style.cssText = `width:${source.width * scale}px;height:${source.height * scale}px`;
      label.textContent = button.title = sprite.name;
      if (sprite.frames.length > 1) {
        const count = document.createElement('small');
        count.textContent = sprite.frames.length;
        count.title = plural(sprite.frames.length, 'frame');
        button.append(count);
      }
      Object.assign(button.dataset, { action: 'sprite', arg: sprite.id });
      button.append(image, label);
      return button;
    }));
    renderedSprites = sprites;
  }
  for (const button of list.children) button.setAttribute('aria-pressed', button.dataset.arg === state.spriteId);
  if (renderedSpriteId !== state.spriteId) list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  renderedSpriteId = state.spriteId;
}

function renderSpriteDetails() {
  const { name, w, h, layer, solid } = currentSprite();
  $('spriteName').value = name;
  $('sizeButton').firstElementChild.textContent = `${w} × ${h} tiles`;
  $('solid').checked = solid;
  $$('[data-action=layer]').forEach(el => el.setAttribute('aria-pressed', el.dataset.arg === layer));
  resizePicker.show(w, h);
}

function renderPalette() {
  const { name, colors } = currentPalette(), index = colors.indexOf(state.color), listed = index >= 0;
  if (listed) state.slot = index;
  state.slot = Math.min(state.slot, colors.length - 1);
  $('paletteButton').querySelector('span').textContent = name;
  $('paletteCount').hidden = isComplete(currentPalette());
  $('paletteCount').textContent = `${colors.length} colours. ${colors.length > PALETTE_SIZE ? `Remove ${colors.length - PALETTE_SIZE}` : `Add ${PALETTE_SIZE - colors.length}`}, or switch palette, to match the ${PALETTE_SIZE}-colour limit.`;
  $('palette').replaceChildren(...colors.map((color, i) => {
    const button = document.createElement('button');
    button.style.setProperty('--c', color);
    button.title = color;
    button.setAttribute('aria-label', color);
    button.setAttribute('aria-pressed', color === state.color);
    button.classList.toggle('slot', !listed && i === state.slot);
    Object.assign(button.dataset, { action: 'color', arg: color });
    return button;
  }));
  const [previousChip, currentChip] = $('swap').children, { h, s, v } = state.hsv, toggle = $('paletteToggle'), knob = $('shade').firstElementChild;
  previousChip.style.setProperty('--c', state.previousColor);
  currentChip.style.setProperty('--c', state.color);
  if (document.activeElement !== $('hex')) $('hex').value = state.color;
  const change = paletteChange();
  toggle.querySelector('use').setAttribute('href', { remove: '#i-trash', add: '#i-add', replace: '#i-replace' }[change] ?? '#i-replace');
  toggle.title = { remove: 'Remove from palette', add: 'Add to palette', replace: `Replace ${colors[state.slot]} with this colour, in the palette and in every sprite` }[change] ?? 'Change the colour first, then tap here to replace this palette slot';
  toggle.setAttribute('aria-label', toggle.title);
  toggle.disabled = !change;
  $('panel').style.setProperty('--hue', `hsl(${h} 100% 50%)`);
  $('hue').value = h;
  knob.style.left = `${s * 100}%`;
  knob.style.top = `${(1 - v) * 100}%`;
  $('shade').setAttribute('aria-valuetext', `Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`);
}

/** What the button beside the hex code does: a full palette can only have its slots replaced. */
function paletteChange() {
  const { colors } = currentPalette(), listed = colors.includes(state.color);
  if (listed) return colors.length > PALETTE_SIZE ? 'remove' : null;
  return colors.length < PALETTE_SIZE ? 'add' : colors.length === PALETTE_SIZE ? 'replace' : null;
}

function setColor(hex, hsv = hexToHsv(hex)) {
  if (!hsv.s) hsv.h = state.hsv.h;
  Object.assign(state, { color: hex, hsv });
  renderPalette();
  saver.schedule();
}
function switchColor(hex) {
  if (hex !== state.color) state.previousColor = state.color;
  setColor(hex);
  if (['eraser', 'pick'].includes(state.drawTool)) { state.drawTool = 'pencil'; refreshControls(); }
}
function pickShade(s, v) {
  const hsv = { h: state.hsv.h, s: clamp(s, 0, 1), v: clamp(v, 0, 1) };
  setColor(hsvToHex(hsv), hsv);
}

/** Three by three grid for choosing a size in tiles. */
class SizePicker {
  constructor(container, onPick) {
    this.buttons = Array.from({ length: MAX_TILES * MAX_TILES }, (_, i) => {
      const button = document.createElement('button'), w = i % MAX_TILES + 1, h = Math.floor(i / MAX_TILES) + 1;
      button.title = `${w} × ${h} tiles`;
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => { this.show(w, h); onPick?.(w, h); });
      return button;
    });
    container.append(...this.buttons);
  }
  show(w, h) {
    Object.assign(this, { w, h });
    this.buttons.forEach((button, i) => button.classList.toggle('on', i % MAX_TILES < w && Math.floor(i / MAX_TILES) < h));
  }
}

let toastTimer = 0;
function toast(message, canUndo = false) {
  const box = $('toast');
  box.firstElementChild.textContent = message;
  box.lastElementChild.hidden = !canUndo;
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidePopover(), 5000);
}

function openDialog(id) {
  $$('[popover]:popover-open').forEach(el => el.hidePopover());
  $(id).showModal();
}
const closeDialogs = () => $$('dialog[open]').forEach(dialog => dialog.close());

/** Choices inside dialogs, such as the type of a new sprite. */
const form = { newLayer: 'object', importLayer: 'ground', importTarget: 'current', importAs: 'separate' };
function setForm(key, value) {
  form[key] = value;
  $$(`[data-form=${key}]`).forEach(el => el.setAttribute('aria-pressed', el.dataset.value === value));
}

/* ---------- Import ---------- */

const importer = {
  images: [], sets: [], atlas: null, sprites: [],

  async open(files) {
    try {
      Object.assign(this, { images: [], sets: [], atlas: null });
      for (const file of files) await this.read(file);
      if (!this.images.length && !this.sets.length) { if (this.atlas) throw new Error('Choose the sheet PNG together with its JSON file.'); return; }
      this.show();
    } catch (error) {
      toast(error instanceof SyntaxError ? "That JSON file can't be read. It may be damaged." : error.message);
    }
  },
  async read(file) {
    const extension = file.name.split('.').pop().toLowerCase(), name = file.name.replace(/\.[^.]+$/, '');
    if (extension === 'json') {
      const data = JSON.parse(await file.text());
      if (data?.frames) this.atlas = data;
      else this.sets.push(parseSet(data));
    } else if (extension === 'hex') {
      const palette = parsePaletteText(name, await file.text());
      closeDialogs();
      paletteDialog.open();
      paletteDialog.add(palette);
    } else if (extension === 'png') {
      const bitmap = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} can't be read as an image.`); });
      if (bitmap.width * bitmap.height > 4096 * 4096) throw new Error(`${file.name} is larger than 4096 × 4096 px.`);
      const canvas = makeCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const px = new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer).map(value => value >>> 24 < 8 ? 0 : value);
      this.images.push({ name, canvas, px, width: canvas.width, height: canvas.height });
    } else throw new Error(extension === 'zip' ? 'Unzip the bundle first, then import the set file inside it.' : `${file.name} isn't a PNG, set or palette file.`);
  },
  isLarge: image => image.width > MAX_TILES * TILE || image.height > MAX_TILES * TILE,
  canSlice() { return !this.atlas && (this.images.length === 1 || this.images.some(this.isLarge)); },
  show() {
    const [image] = this.images, small = image && !this.isLarge(image);
    slicePicker.show(small ? Math.ceil(image.width / TILE) : 1, small ? Math.ceil(image.height / TILE) : 1);
    $('importImageOptions').hidden = !image || !!this.atlas;
    $('sliceField').hidden = !this.canSlice();
    $('importPreview').hidden = !image;
    setForm('importAs', 'separate');
    setForm('importLayer', small ? 'object' : 'ground');
    setForm('importTarget', image ? 'current' : 'new');
    this.update();
    openDialog('importDialog');
  },
  update() {
    this.sprites = this.collect();
    const canAnimate = !this.atlas && this.images.length === 1 && !this.sets.length && this.sprites.length > 1 && this.sprites.length <= MAX_FRAMES;
    $('importAsField').hidden = !canAnimate;
    if (canAnimate && form.importAs === 'animation') this.sprites = [createSprite({ ...this.sprites[0], name: this.images[0].name.slice(0, 40), frames: this.sprites.flatMap(sprite => sprite.frames) })];
    $('sliceText').textContent = `Sprite size: ${slicePicker.w} × ${slicePicker.h} tiles`;
    $('importSummary').textContent = this.sprites.length ? `${plural(this.sprites.length, 'sprite')} found${this.sprites.length === 1 && this.sprites[0].frames.length > 1 ? `, with ${this.sprites[0].frames.length} frames` : ''}.${this.images.some(i => i.width % TILE || i.height % TILE) && !this.atlas ? " The image doesn't divide into 16 px tiles, so the edges get transparent padding." : ''}` : 'No sprites found. The image is empty.';
    $('importOk').disabled = !this.sprites.length;
    const extra = offPaletteColors(this.sprites, currentPalette().colors).size;
    $('matchField').hidden = !extra || this.keepsOwnSets();
    $('matchText').textContent = `Match to the ${currentPalette().name} palette (${plural(extra, 'colour')} not in it)`;
    if (this.images.length) this.renderPreview(this.images[0]);
  },
  /** Whole sets opened as new sets bring their own palettes. */
  keepsOwnSets() { return form.importTarget === 'new' && this.sets.length > 0 && !this.images.length; },
  recolor() {
    const { colors } = currentPalette();
    return $('matchPalette').checked ? createRecolor(colors, colors, 'closest') : pixel => pixel;
  },
  collect() {
    const found = this.sets.flatMap(set => set.sprites);
    for (const image of this.images) {
      if (this.atlas) { found.push(...this.fromAtlas(image)); break; }
      const whole = this.images.length > 1 && !this.isLarge(image);
      const w = whole ? Math.ceil(image.width / TILE) : slicePicker.w, h = whole ? Math.ceil(image.height / TILE) : slicePicker.h;
      const columns = Math.ceil(image.width / (w * TILE)), rows = Math.ceil(image.height / (h * TILE)), single = columns * rows === 1;
      for (let i = 0; i < columns * rows; i++) {
        const px = cropPixels(image.px, image.width, image.height, i % columns * w * TILE, Math.floor(i / columns) * h * TILE, w * TILE, h * TILE);
        if (px.some(Boolean)) found.push(createSprite({ name: single ? image.name.slice(0, 40) : `${image.name.slice(0, 34)} ${i + 1}`, w, h, layer: form.importLayer, frames: [px] }));
      }
    }
    return found.slice(0, 1024);
  },
  fromAtlas(image) {
    const frames = Array.isArray(this.atlas.frames) ? this.atlas.frames.map(f => [f.filename, f]) : Object.entries(this.atlas.frames);
    const single = frames.flatMap(([name, { frame, layer, solid, fps }]) => {
      const w = Math.ceil(frame?.w / TILE), h = Math.ceil(frame?.h / TILE);
      if (!(w >= 1 && h >= 1 && w <= MAX_TILES && h <= MAX_TILES)) return [];
      return [createSprite({ name: String(name).replace(/\.png$/i, '').slice(0, 40), w, h, layer: layer === 'ground' ? 'ground' : 'object', solid: !!solid, fps: clamp(Math.round(fps) || DEFAULT_FPS, 1, MAX_FPS), frames: [cropPixels(image.px, image.width, image.height, frame.x, frame.y, w * TILE, h * TILE)] })];
    });
    // "animations" lists the frame names that belong together, in order.
    const byName = new Map(single.map(sprite => [sprite.name, sprite])), joined = new Map(), used = new Set();
    for (const [name, members] of Object.entries(this.atlas.animations ?? {})) {
      const parts = members.map(member => byName.get(String(member).replace(/\.png$/i, '').slice(0, 40))).filter(Boolean).slice(0, MAX_FRAMES);
      if (!parts.length || parts.some(part => part.w !== parts[0].w || part.h !== parts[0].h)) continue;
      joined.set(parts[0], { ...parts[0], name: name.slice(0, 40), frames: parts.flatMap(part => part.frames) });
      parts.forEach(part => used.add(part));
    }
    return single.flatMap(sprite => joined.get(sprite) ?? (used.has(sprite) ? [] : sprite));
  },
  renderPreview(image) {
    const canvas = $('importPreview'), scale = Math.max(1, Math.floor(380 / image.width)), ctx = canvas.getContext('2d');
    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(pixelsToCanvas(image.px.map(this.recolor()), image.width, image.height), 0, 0, canvas.width, canvas.height);
    if (!this.canSlice()) return;
    ctx.fillStyle = '#8080c0';
    for (let x = slicePicker.w * TILE; x < image.width; x += slicePicker.w * TILE) ctx.fillRect(x * scale, 0, 1, canvas.height);
    for (let y = slicePicker.h * TILE; y < image.height; y += slicePicker.h * TILE) ctx.fillRect(0, y * scale, canvas.width, 1);
  },
  confirm() {
    closeDialogs();
    const sprites = this.keepsOwnSets() ? this.sprites : recolorSprites(this.sprites, this.recolor()), isNew = form.importTarget === 'new', name = this.images[0]?.name ?? 'Imported set';
    if (this.keepsOwnSets()) this.sets.forEach(addSet);
    else if (isNew) addSet({ ...createSet(name.slice(0, 40), currentSet().palettes, activeIndex(currentSet())), sprites });
    else editSet('draw', { sprites: [...currentSet().sprites, ...sprites] }, sprites[0].id);
    toast(`Imported ${plural(sprites.length, 'sprite')}`);
  },
};

/* ---------- Palettes dialog: add palettes, preview a swap, apply it ---------- */

const paletteDialog = {
  chosenId: null,

  open() {
    this.chosenId = currentSet().paletteId;
    $('paletteUrl').value = '';
    this.showProblem('');
    this.showManualStep(null);
    this.render();
    openDialog('paletteDialog');
  },
  chosen() { return currentSet().palettes.find(palette => palette.id === this.chosenId) ?? currentPalette(); },
  mode() { return isComplete(currentPalette()) && isComplete(this.chosen()) ? state.options.recolorMode : 'closest'; },
  recolored() {
    const chosen = this.chosen(), { sprites } = currentSet();
    return chosen === currentPalette() ? sprites : recolorSprites(sprites, createRecolor(currentPalette().colors, chosen.colors, this.mode()));
  },
  choose(id) {
    this.chosenId = id;
    this.render();
  },
  render() {
    const { palettes, paletteId } = currentSet(), isCurrent = this.chosen().id === paletteId;
    $('paletteList').replaceChildren(...palettes.map(palette => this.row(palette)));
    $$('[data-mode]').forEach(el => {
      el.setAttribute('aria-pressed', el.dataset.arg === this.mode());
      el.disabled = isCurrent || (el.dataset.arg === 'slot' && !(isComplete(currentPalette()) && isComplete(this.chosen())));
    });
    $('usePalette').disabled = isCurrent;
    $('usePalette').textContent = isCurrent ? 'In use' : 'Use palette';
    this.renderPreview();
  },
  row(palette) {
    const row = document.createElement('div'), pick = document.createElement('button'), name = document.createElement('span'), strip = document.createElement('i'), remove = document.createElement('button');
    row.className = 'paletteRow';
    pick.className = 'choice';
    pick.setAttribute('role', 'radio');
    pick.setAttribute('aria-checked', palette.id === this.chosen().id);
    Object.assign(pick.dataset, { action: 'choosePalette', arg: palette.id });
    name.textContent = isComplete(palette) ? palette.name : `${palette.name} (${palette.colors.length} colours)`;
    const share = 100 / palette.colors.length;
    strip.style.background = `linear-gradient(90deg,${palette.colors.map((color, i) => `${color} ${i * share}% ${(i + 1) * share}%`).join(',')})`;
    pick.append(name, strip);
    remove.className = 'icon danger';
    remove.title = palette.id === currentSet().paletteId ? "The palette in use can't be deleted" : `Delete ${palette.name}`;
    remove.setAttribute('aria-label', remove.title);
    remove.disabled = palette.id === currentSet().paletteId;
    Object.assign(remove.dataset, { action: 'deletePalette', arg: palette.id });
    remove.append(iconSvg('trash'));
    row.append(pick, remove);
    return row;
  },
  /** The current sprite beside the busiest part of the map, both in the chosen colours. */
  renderPreview() {
    const canvas = $('palettePreview'), ctx = canvas.getContext('2d'), columns = 24, rows = 9, sprites = this.recolored();
    const lookup = new Map(sprites.map(sprite => [sprite.id, sprite])), { ground, objects } = currentSet().world, sprite = lookup.get(state.spriteId);
    const { x: left, y: top } = this.busiestCorner(columns, rows);
    canvas.width = columns * TILE;
    canvas.height = rows * TILE;
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
      const tile = lookup.get(ground[(top + y) * MAP + left + x]);
      if (tile) ctx.drawImage(spriteCanvas(tile), (left + x) % tile.w * TILE, (top + y) % tile.h * TILE, TILE, TILE, x * TILE, y * TILE, TILE, TILE);
    }
    objects.filter(o => lookup.has(o.sprite)).map(o => ({ ...o, art: lookup.get(o.sprite) })).sort((a, b) => a.y + a.art.h - b.y - b.art.h)
      .forEach(({ x, y, art }) => ctx.drawImage(spriteCanvas(art), (x - left) * TILE, (y - top) * TILE));
    const spriteView = $('paletteSprite');
    spriteView.width = sprite.w * TILE;
    spriteView.height = sprite.h * TILE;
    spriteView.getContext('2d').drawImage(spriteCanvas(sprite), 0, 0);
  },
  busiestCorner(columns, rows) {
    const kinds = new Map();
    let best = { x: 0, y: 0, score: -1 };
    for (let y = 0; y <= MAP - rows; y += 2) for (let x = 0; x <= MAP - columns; x += 2) {
      kinds.clear();
      for (const o of currentSet().world.objects) if (o.x >= x && o.y >= y && o.x < x + columns - 2 && o.y < y + rows - 2) kinds.set(o.sprite, true);
      if (kinds.size > best.score) best = { x, y, score: kinds.size };
    }
    return best;
  },
  showProblem(message) {
    $('paletteProblem').textContent = message;
    $('paletteProblem').hidden = !message;
  },
  showManualStep(source) {
    this.source = source;
    $('paletteManual').hidden = !source;
    if (!source) return;
    $('paletteLink').href = source.url;
    $('paletteLink').textContent = `Open ${source.name}.hex`;
    $('paletteText').value = '';
  },
  /** Adds what is in the link field, or the colours pasted after the link could not be loaded. */
  async submit() {
    const pasted = this.source && $('paletteText').value.trim(), entry = $('paletteUrl').value.trim();
    this.showProblem('');
    try {
      if (pasted) return this.add(parsePaletteText(this.source.name, pasted));
      const source = parseLospecUrl(entry);
      if (!source) {
        if (/^#?[0-9a-f]{6}([\s,;]|$)/i.test(entry)) return this.add(parsePaletteText('Pasted palette', entry));
        throw new Error('Paste a Lospec palette link, such as https://lospec.com/palette-list/ssfk17.hex');
      }
      if (currentSet().palettes.some(palette => palette.name === source.name)) throw new Error(`${source.name} is already in this set.`);
      const text = await this.load(source.url);
      if (text === null) this.showManualStep(source);
      else this.add(parsePaletteText(source.name, text));
    } catch (error) { this.showProblem(error.message); }
  },
  /** Resolves to null where the page may not reach Lospec. */
  async load(url) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      return response.ok ? await response.text() : null;
    } catch { return null; }
  },
  add(palette) {
    const { palettes } = currentSet();
    palette.name = uniqueName(palette.name, new Set(palettes.map(p => p.name)));
    editSet('draw', { palettes: [...palettes, palette] });
    $('paletteUrl').value = '';
    this.showProblem('');
    this.showManualStep(null);
    this.choose(palette.id);
    $('paletteList').lastElementChild.scrollIntoView({ block: 'nearest' });
  },
  apply() {
    const chosen = this.chosen(), sprites = this.recolored(), color = chosen.colors[Math.min(state.slot, chosen.colors.length - 1)];
    closeDialogs();
    state.selection = null;
    editSet('draw', { sprites, paletteId: chosen.id });
    setColor(color);
    toast(`Now using ${chosen.name}`, state.mode === 'draw');
  },
};

/* ---------- Export ---------- */

/** Places sprites on a tile grid, each in the first gap that fits. The frames of an animation stay in one row. */
function packSprites(sprites) {
  const columns = Math.max(16, ...sprites.map(sprite => sprite.w * sprite.frames.length)), taken = new Set(), names = new Set(), frames = [], entries = [];
  let rows = 0;
  for (const sprite of sprites) {
    const count = sprite.frames.length, width = sprite.w * count;
    const cells = (x, y) => Array.from({ length: width * sprite.h }, (_, i) => (y + Math.floor(i / width)) * columns + x + i % width);
    let slot = 0;
    while (slot % columns + width > columns || cells(slot % columns, Math.floor(slot / columns)).some(cell => taken.has(cell))) slot++;
    const x = slot % columns, y = Math.floor(slot / columns);
    cells(x, y).forEach(cell => taken.add(cell));
    rows = Math.max(rows, y + sprite.h);
    const name = uniqueName(sprite.name, names);
    const cuts = sprite.frames.map((_, i) => ({ sprite, index: i, name: count > 1 ? uniqueName(`${name}-${i + 1}`, names) : name, x: (x + i * sprite.w) * TILE, y: y * TILE }));
    entries.push({ sprite, name, cuts });
    frames.push(...cuts);
  }
  return { entries, frames, width: columns * TILE, height: rows * TILE };
}

const exporter = {
  json: data => new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  png: canvas => new Promise(resolve => canvas.toBlob(resolve, 'image/png')),

  sheet({ frames, width, height }) {
    const canvas = makeCanvas(width, height), ctx = canvas.getContext('2d');
    for (const { sprite, index, x, y } of frames) ctx.drawImage(spriteCanvas(sprite, index), x, y);
    return this.png(canvas);
  },
  /** TexturePacker-style JSON hash, which Phaser, PixiJS and others load directly. */
  atlas({ entries, frames, width, height }, image) {
    return this.json({
      frames: Object.fromEntries(frames.map(({ sprite, name, x, y }) => {
        const w = sprite.w * TILE, h = sprite.h * TILE;
        return [name, { frame: { x, y, w, h }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w, h }, sourceSize: { w, h }, tiles: { w: sprite.w, h: sprite.h }, layer: sprite.layer, solid: sprite.solid, ...(sprite.frames.length > 1 && { fps: sprite.fps }) }];
      })),
      animations: Object.fromEntries(entries.filter(({ cuts }) => cuts.length > 1).map(({ name, cuts }) => [name, cuts.map(cut => cut.name)])),
      meta: { image, size: { w: width, h: height }, scale: '1', format: 'RGBA8888', tileSize: TILE },
    });
  },
  map({ entries }, world) {
    const names = new Map(entries.map(({ sprite, name }) => [sprite.id, name]));
    return this.json({
      width: MAP, height: MAP, tileSize: TILE,
      ground: Array.from({ length: MAP }, (_, y) => world.ground.slice(y * MAP, (y + 1) * MAP).map(id => names.get(id) ?? null)),
      objects: world.objects.filter(o => names.has(o.sprite)).map(o => ({ sprite: names.get(o.sprite), x: o.x, y: o.y })),
    });
  },
  async build(kind) {
    const set = currentSet(), slug = fileSlug(set.name), packed = packSprites(set.sprites);
    const setFile = () => new Blob([JSON.stringify(serializeSet(set))], { type: 'application/json' });
    if (kind === 'sheet') return [`${slug}.png`, await this.sheet(packed)];
    if (kind === 'atlas') return [`${slug}.json`, this.atlas(packed, `${slug}.png`)];
    if (kind === 'set') return [`${slug}-set.json`, setFile()];
    const names = new Set(), files = [[`${slug}.png`, await this.sheet(packed)], [`${slug}.json`, this.atlas(packed, `${slug}.png`)], [`${slug}-map.json`, this.map(packed, set.world)], [`${slug}-set.json`, setFile()]];
    for (const { sprite, name } of packed.entries) files.push([`sprites/${uniqueName(fileSlug(name), names)}.png`, await this.png(frameStrip(sprite))]);
    for (const { name, colors } of set.palettes) files.push([`palettes/${uniqueName(fileSlug(name), names)}.hex`, new Blob([colors.map(color => color.slice(1)).join('\n')])]);
    return [`${slug}.zip`, await makeZip(files)];
  },
  async run(kind) {
    await this.save(...await this.build(kind));
  },
  async save(filename, data) {
    try {
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(data), download: filename });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      toast(`Exported ${filename}`);
    } catch {
      toast("The file couldn't be saved. Check that this browser allows downloads, then export again.");
    }
  },
};

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
const crc32 = bytes => (bytes.reduce((crc, byte) => crcTable[(crc ^ byte) & 255] ^ (crc >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

/** Minimal ZIP writer. Files are stored uncompressed because PNG is already compressed. */
async function makeZip(files) {
  const little = (...fields) => {
    const bytes = [];
    for (const [value, size] of fields) for (let i = 0; i < size; i++) bytes.push((value >>> (8 * i)) & 255);
    return Uint8Array.from(bytes);
  };
  const now = new Date(), time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), utf8Names = 0x800;
  const parts = [], directory = [];
  let offset = 0;
  for (const [name, blob] of files) {
    const path = new TextEncoder().encode(name), data = new Uint8Array(await blob.arrayBuffer());
    const common = [[20, 2], [utf8Names, 2], [0, 2], [time, 2], [date, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [path.length, 2], [0, 2]];
    parts.push(little([0x04034b50, 4], ...common), path, data);
    directory.push(little([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), path);
    offset += 30 + path.length + data.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  return new Blob([...parts, ...directory, little([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [directorySize, 4], [offset, 4], [0, 2])], { type: 'application/zip' });
}

/* ---------- Actions: every button names one of these in data-action ---------- */

const actions = {
  mode(mode) {
    drawing.cancel();
    mapping.cancel();
    state.mode = mode;
    state.playing = false;
    drawing.hoverCell = mapping.hoverCell = null;
    refreshControls();
    saver.schedule();
    if (mode === 'world' && state.worldTool === 'walk') walker.start();
  },
  tool(tool) {
    if (state.mode === 'draw') {
      if (tool === 'pick' && !['pick', 'eraser', 'hand', 'select'].includes(state.drawTool)) state.toolBeforePick = state.drawTool;
      state.drawTool = tool;
    } else {
      const starts = tool === 'walk' && state.worldTool !== 'walk';
      state.worldTool = tool;
      if (starts) walker.start();
    }
    refreshControls();
  },
  undo: () => timeTravel('undo'),
  redo: () => timeTravel('redo'),
  undoToast() { $('toast').hidePopover(); timeTravel('undo'); },
  zoom: direction => activeView().step(Number(direction)),
  fit: () => activeView().fit(),
  dialog(id) {
    if (id === 'newSpriteDialog') {
      $('newSpriteName').value = uniqueName('Sprite', new Set(currentSet().sprites.map(s => s.name)));
      newSizePicker.show(1, 1);
      $('newSizeText').textContent = 'Size: 1 × 1 tiles, 16 × 16 px';
      setForm('newLayer', form.newLayer);
    }
    openDialog(id);
    if (id === 'newSpriteDialog' && matchMedia('(pointer:fine)').matches) $('newSpriteName').select();
  },
  close: closeDialogs,

  sprite(id) {
    selectSprite(id);
    if (state.mode === 'world') {
      if (state.worldTool === 'walk') walker.spriteId = id;
      else if (state.worldTool !== 'fill' || spriteById(id).layer !== 'ground') state.worldTool = 'stamp';
    }
    refresh();
  },
  createSprite() {
    const sprite = createSprite({ name: $('newSpriteName').value.trim() || 'Sprite', w: newSizePicker.w, h: newSizePicker.h, layer: form.newLayer, solid: false });
    closeDialogs();
    editSet('draw', { sprites: [...currentSet().sprites, sprite] }, sprite.id);
    if (['select', 'pick', 'eraser', 'hand'].includes(state.drawTool)) state.drawTool = 'pencil';
    actions.mode('draw');
  },
  duplicate() {
    const { sprites } = currentSet(), source = currentSprite();
    const copy = createSprite({ ...source, name: uniqueName(source.name, new Set(sprites.map(s => s.name))) });
    editSet('draw', { sprites: sprites.toSpliced(sprites.indexOf(source) + 1, 0, copy) }, copy.id);
  },
  deleteSprite() {
    const { sprites } = currentSet(), sprite = currentSprite(), index = sprites.indexOf(sprite);
    let rest = sprites.filter(s => s !== sprite);
    if (!rest.length) rest = [createSprite({ name: 'Sprite 1' })];
    editSet('draw', { sprites: rest }, rest[Math.min(index, rest.length - 1)].id);
    toast(`Deleted ${sprite.name}`, true);
  },
  reorder(direction) {
    const sprites = [...currentSet().sprites], from = sprites.indexOf(currentSprite()), to = from + Number(direction);
    if (to < 0 || to >= sprites.length) return;
    [sprites[from], sprites[to]] = [sprites[to], sprites[from]];
    renderedSpriteId = null;
    editSet('draw', { sprites });
  },
  layer(layer) { if (currentSprite().layer !== layer) editSprite({ layer }); },
  exportSprite: async () => exporter.save(`${fileSlug(currentSprite().name)}.png`, await exporter.png(frameStrip(currentSprite()))),
  editSprite: () => actions.mode('draw'),

  color: switchColor,
  swapColors: () => switchColor(state.previousColor),
  togglePaletteColor() {
    const { palettes, sprites } = currentSet(), palette = currentPalette(), { color, slot } = state, change = paletteChange();
    if (!change) return;
    const colors = change === 'remove' ? palette.colors.filter(c => c !== color) : change === 'add' ? [...palette.colors, color] : palette.colors.with(slot, color);
    const patch = { palettes: palettes.map(p => p === palette ? { ...p, colors } : p) };
    if (change === 'replace') { patch.sprites = recolorSprites(sprites, createRecolor(palette.colors, colors, 'slot')); state.selection = null; }
    editSet('draw', patch);
  },
  palettes: () => paletteDialog.open(),
  choosePalette: id => paletteDialog.choose(id),
  recolorMode(mode) { state.options.recolorMode = mode; paletteDialog.render(); saver.schedule(); },
  addPalette: () => paletteDialog.submit(),
  usePalette: () => paletteDialog.apply(),
  deletePalette(id) {
    editSet('draw', { palettes: currentSet().palettes.filter(palette => palette.id !== id) });
    paletteDialog.render();
  },

  frame: index => selectFrame(Number(index)),
  addFrame() {
    const { frames } = currentSprite(), next = state.frame + 1;
    if (frames.length >= MAX_FRAMES) return toast(`${MAX_FRAMES} frames is the maximum`);
    editSprite({ frames: frames.toSpliced(next, 0, frames[state.frame].slice()) });
    selectFrame(next);
    $('frames').children[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  },
  deleteFrame() {
    const { frames } = currentSprite();
    if (frames.length === 1) return;
    editSprite({ frames: frames.toSpliced(state.frame, 1) });
    selectFrame(state.frame);
  },
  moveFrame(direction) {
    const { frames } = currentSprite(), to = state.frame + Number(direction);
    if (!frames[to]) return;
    editSprite({ frames: frames.with(to, frames[state.frame]).with(state.frame, frames[to]) });
    selectFrame(to);
  },
  play() {
    if (currentSprite().frames.length < 2) return;
    Object.assign(state, { playing: !state.playing, selection: null });
    refreshControls();
  },

  transform: kind => drawing.transform(kind),
  selectAll: () => drawing.selectAll(),
  copy: () => drawing.copy(),
  paste: () => drawing.paste(),
  cut() { drawing.copy(); actions.clearPixels(); },
  clearPixels() { if (state.selection) commitPixels(drawing.withoutSelection(state.selection.base ?? currentPixels())); },
  clearMap() { editSet('world', { world: emptyWorld() }); toast('Map cleared', true); },

  import: () => $('files').click(),
  confirmImport: () => importer.confirm(),
  export: kind => exporter.run(kind),

  openSet(id) { $('setMenu').hidePopover(); openSet(state.sets.find(set => set.id === id)); },
  askSetName(purpose) {
    const isNew = purpose === 'new';
    $('setNameTitle').textContent = isNew ? 'New set' : 'Rename set';
    $('setNameOk').textContent = isNew ? 'Create set' : 'Rename set';
    $('setNameOk').dataset.arg = purpose;
    $('setName').value = isNew ? uniqueName('New set', new Set(state.sets.map(s => s.name))) : currentSet().name;
    openDialog('setNameDialog');
    if (matchMedia('(pointer:fine)').matches) $('setName').select();
  },
  saveSetName(purpose) {
    const name = $('setName').value.trim();
    if (!name) return $('setName').focus();
    closeDialogs();
    if (purpose === 'new') { addSet(createSet(name, currentSet().palettes, activeIndex(currentSet()))); actions.mode('draw'); }
    else { currentSet().name = name; refresh(); }
  },
  duplicateSet() { $('setMenu').hidePopover(); addSet(parseSet(serializeSet(currentSet()))); toast(`Now editing ${currentSet().name}`); },
  addStarter() { $('setMenu').hidePopover(); addSet(starterSet()); toast(`Added ${currentSet().name}`); },
  deleteSet() {
    closeDialogs();
    const { name, palettes } = currentSet();
    histories.delete(state.setId);
    state.sets = state.sets.filter(set => set.id !== state.setId);
    if (!state.sets.length) state.sets.push(createSet('My set', palettes));
    openSet(state.sets[0]);
    toast(`Deleted ${name}`);
  },
};

function renderSetList() {
  $('setList').replaceChildren(...state.sets.map(set => {
    const button = document.createElement('button'), name = document.createElement('span'), count = document.createElement('small');
    name.textContent = set.name;
    count.textContent = plural(set.sprites.length, 'sprite');
    button.className = 'choice';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', set.id === state.setId);
    Object.assign(button.dataset, { action: 'openSet', arg: set.id });
    button.append(name, count);
    return button;
  }));
}

/* ---------- Set-up and events ---------- */

const drawView = new Viewport($('drawCanvas'), { min: 1, max: 64, padding: 24, onChange: requestDraw });
const worldView = new Viewport($('worldCanvas'), { min: .5, max: 10, padding: 0, width: MAP_PX, height: MAP_PX, onChange: requestDraw });
const resizePicker = new SizePicker($('resizePicker'), (w, h) => {
  const sprite = currentSprite(), width = sprite.w * TILE, height = sprite.h * TILE;
  $('sizeMenu').hidePopover();
  state.selection = null;
  if (w !== sprite.w || h !== sprite.h) editSprite({ w, h, frames: sprite.frames.map(px => cropPixels(px, width, height, 0, height - h * TILE, w * TILE, h * TILE)) });
});
const newSizePicker = new SizePicker($('newSizePicker'), (w, h) => { $('newSizeText').textContent = `Size: ${w} × ${h} tiles, ${w * TILE} × ${h * TILE} px`; });
const slicePicker = new SizePicker($('slicePicker'), () => importer.update());

function buildToolbars() {
  const [drawRail, worldRail] = $$('.rail');
  for (const [rail, tools] of [[drawRail, DRAW_TOOLS], [worldRail, WORLD_TOOLS]]) {
    rail.append(...tools.map(([id, label, key]) => {
      const button = document.createElement('button');
      button.title = `${label} (${key.toUpperCase()})`;
      button.setAttribute('aria-label', label);
      Object.assign(button.dataset, { action: 'tool', arg: id });
      button.append(iconSvg(id));
      return button;
    }));
  }
  $('sizes').append(...[1, 2, 3, 4].map(size => {
    const button = document.createElement('button'), dot = document.createElement('i');
    button.className = 'size';
    button.title = `${size} px brush`;
    button.setAttribute('aria-label', button.title);
    Object.assign(button.dataset, { key: 'size', value: size });
    dot.style.cssText = `width:${size * 4}px;height:${size * 4}px`;
    button.append(dot);
    return button;
  }));
}

function onClick({ target }) {
  const button = target.closest('[data-action],[data-key],[data-form]');
  if (!button) return;
  const { action, arg, key, value } = button.dataset;
  if (action) actions[action](arg);
  else if (key) {
    state.options[key] = value === undefined ? !state.options[key] : JSON.parse(value);
    refreshControls();
    saver.schedule();
  } else {
    setForm(button.dataset.form, value);
    if (button.dataset.form.startsWith('import')) importer.update();
  }
}

const COMMAND_KEYS = { c: 'copy', x: 'cut', v: 'paste', a: 'selectAll', d: 'duplicate' };
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function onKeyDown(event) {
  const key = event.key.toLowerCase(), dialog = document.querySelector('dialog[open]'), typing = event.target.matches('input[type=text]');
  if (dialog) {
    if (key === 'enter' && typing) dialog.querySelector(event.target.dataset.enter ?? '.filled')?.click();
    return;
  }
  if (typing) { if (key === 'enter' || key === 'escape') event.target.blur(); return; }
  if (event.target.matches('input[type=range],#shade') && event.key in ARROWS) return;
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') timeTravel(event.shiftKey ? 'redo' : 'undo');
    else if (key === 'y') timeTravel('redo');
    else if (key in COMMAND_KEYS && state.mode === 'draw') actions[COMMAND_KEYS[key]]();
    else return;
    return event.preventDefault();
  }
  const walking = state.mode === 'world' && state.worldTool === 'walk';
  if (walking && (event.key in ARROWS || 'wasd'.includes(key))) { walker.keys.add(key); return event.preventDefault(); }
  if (event.altKey) return;
  if (key === ' ') {
    if (event.target.matches('button:focus-visible')) return;
    spaceHeld = true;
  } else if (event.key in ARROWS && state.mode === 'draw') drawing.nudge(...ARROWS[event.key]);
  else if ((key === 'delete' || key === 'backspace') && state.mode === 'draw') actions.clearPixels();
  else if (key === 'escape') { if (walking) actions.tool('stamp'); else if (state.selection) { state.selection = null; refreshControls(); } return; }
  else if (key === '[' || key === ']') { state.options.size = clamp(state.options.size + (key === ']' ? 1 : -1), 1, 4); refreshControls(); }
  else if (key === '1' || key === '2') actions.mode(key === '1' ? 'draw' : 'world');
  else if ((key === ',' || key === '.') && state.mode === 'draw') { const count = currentSprite().frames.length; selectFrame((state.frame + (key === '.' ? 1 : count - 1)) % count); }
  else if (key === 'f' && state.mode === 'draw') actions.addFrame();
  else if (key === 't' && state.mode === 'draw') actions.play();
  else if (key === '0') actions.fit();
  else if (key === '+' || key === '=') actions.zoom(1);
  else if (key === '-') actions.zoom(-1);
  else if (key === '#') { const option = state.mode === 'draw' ? 'grid' : 'mapGrid'; state.options[option] = !state.options[option]; refreshControls(); }
  else if (key === 'x') actions.swapColors();
  else if (key === 'n') actions.dialog('newSpriteDialog');
  else {
    const tool = (state.mode === 'draw' ? DRAW_TOOLS : WORLD_TOOLS).find(([, , shortcut]) => shortcut === key);
    if (!tool) return;
    actions.tool(tool[0]);
  }
  event.preventDefault();
}

function bindColorPicker() {
  const shade = $('shade');
  const pick = event => {
    const box = shade.getBoundingClientRect();
    pickShade((event.clientX - box.left) / box.width, 1 - (event.clientY - box.top) / box.height);
  };
  shade.addEventListener('pointerdown', event => { shade.setPointerCapture(event.pointerId); state.previousColor = state.color; pick(event); });
  shade.addEventListener('pointermove', event => { if (shade.hasPointerCapture(event.pointerId)) pick(event); });
  shade.addEventListener('keydown', event => {
    if (!(event.key in ARROWS)) return;
    const [dx, dy] = ARROWS[event.key];
    event.preventDefault();
    pickShade(state.hsv.s + dx * .02, state.hsv.v - dy * .02);
  });
  $('hue').addEventListener('input', event => {
    const hsv = { ...state.hsv, h: Number(event.target.value) };
    setColor(hsvToHex(hsv), hsv);
    state.hsv.h = hsv.h;
  });
  $('hex').addEventListener('input', event => { const hex = parseHex(event.target.value); if (hex && event.target.value.replace('#', '').length === 6) setColor(hex); });
  $('hex').addEventListener('change', event => { const hex = parseHex(event.target.value); if (hex) setColor(hex); event.target.value = state.color; });
}

function bindDropTarget() {
  let depth = 0;
  const show = visible => { $('drop').hidden = !visible; };
  addEventListener('dragenter', event => { event.preventDefault(); depth++; show(true); });
  addEventListener('dragover', event => event.preventDefault());
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; show(false); } });
  addEventListener('drop', event => { event.preventDefault(); depth = 0; show(false); importer.open([...event.dataTransfer.files]); });
}

function placePopover(event) {
  if (event.newState !== 'open') return;
  const menu = event.target, anchor = document.querySelector(`[popovertarget=${menu.id}]`).getBoundingClientRect();
  if (menu.id === 'setMenu') renderSetList();
  menu.style.left = `${clamp(anchor.left, 8, innerWidth - 248)}px`;
  if (anchor.top > innerHeight / 2) Object.assign(menu.style, { top: 'auto', bottom: `${innerHeight - anchor.top + 4}px` });
  else Object.assign(menu.style, { top: `${anchor.bottom + 4}px`, bottom: 'auto' });
}

function start() {
  buildToolbars();
  saver.load();
  new PointerInput(drawView, drawing);
  new PointerInput(worldView, mapping);
  bindColorPicker();
  bindDropTarget();

  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', event => { walker.keys.delete(event.key.toLowerCase()); if (event.key === ' ') spaceHeld = false; });
  addEventListener('blur', () => { walker.keys.clear(); spaceHeld = false; });
  $$('#setMenu,#sizeMenu,#frameMenu').forEach(menu => menu.addEventListener('beforetoggle', placePopover));
  $('spriteName').addEventListener('change', event => { const name = event.target.value.trim(); if (name && name !== currentSprite().name) editSprite({ name }); else event.target.value = currentSprite().name; });
  $('solid').addEventListener('change', event => editSprite({ solid: event.target.checked }));
  $('fps').addEventListener('input', event => { $('fpsText').textContent = `Speed: ${plural(Number(event.target.value), 'frame')} per second`; });
  $('fps').addEventListener('change', event => editSprite({ fps: Number(event.target.value) }));
  $('fingerDraws').addEventListener('change', event => { state.options.fingerDraws = event.target.checked; saver.schedule(); });
  $('files').addEventListener('change', event => { importer.open([...event.target.files]); event.target.value = ''; });
  $('matchPalette').addEventListener('change', () => importer.update());
  $('paletteText').addEventListener('paste', () => setTimeout(() => paletteDialog.submit()));
  $('sprites').addEventListener('dblclick', () => actions.mode('draw'));

  const flush = () => { if (saver.timer) saver.save(); };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  const onTheme = () => { mapping.groundKey = []; requestDraw(); };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onTheme);
  new MutationObserver(onTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  refresh();
}

start();
