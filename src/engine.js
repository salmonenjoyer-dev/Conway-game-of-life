/**
 * Conway's Game of Life engine — sparse, unbounded universe.
 *
 * Live cells are a Set of packed integer keys, so the board has no edges:
 * patterns can travel as far as the coordinate range allows (about
 * +/-1,000,000 cells from the origin; cells outside it are ignored).
 *
 * The engine also keeps a "death memory" Map (cell -> generation of death): every place a live cell died,
 * so the renderer can draw a faint mark there.
 *
 * Rules are Life-like (B.../S...) and default to Conway's B3/S23.
 */

const MAX_UNDO = 50;
const MAX_DIED = 200000;

const OFFSET = 2 ** 20; // coordinates are valid in [-OFFSET, OFFSET)
const SPAN = 2 ** 21;

/** Pack (x, y) into a single safe-integer key, or -1 when out of range. */
export function packKey(x, y) {
  if (!(x >= -OFFSET && x < OFFSET && y >= -OFFSET && y < OFFSET)) return -1;
  return (x + OFFSET) * SPAN + (y + OFFSET);
}

/** Inverse of packKey. */
export function unpack(key) {
  const kx = Math.floor(key / SPAN);
  return [kx - OFFSET, key - kx * SPAN - OFFSET];
}

function keyX(key) {
  return Math.floor(key / SPAN) - OFFSET;
}

function keyY(key) {
  return (key % SPAN) - OFFSET;
}

/** Order-independent mixing of one key into two 32-bit accumulators. */
function mixKey(key) {
  const lo = key % 4294967296 | 0;
  const hi = Math.floor(key / 4294967296) | 0;
  let h = Math.imul(lo ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(hi + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h | 0;
}

function cloneSet(set) {
  return new Set(set);
}

function cloneMap(map) {
  return new Map(map);
}

export class GameOfLifeEngine {
  /** @type {Set<number>} */
  #live = new Set();
  /** @type {Map<number, number>} key -> generation of the latest death */
  #died = new Map();
  #generation = 0;
  #lastBirths = 0;
  #lastDeaths = 0;
  /** @type {Uint8Array} index = neighbour count, 1 = birth. */
  #birth = new Uint8Array(9);
  /** @type {Uint8Array} index = neighbour count, 1 = survival. */
  #survival = new Uint8Array(9);
  /** @type {{ live: Set<number>, died: Map<number, number> } | null} */
  #initialSnapshot = null;
  /** @type {Array<{ live: Set<number>, died: Map<number, number>, generation: number }>} */
  #undoStack = [];

  constructor() {
    this.#birth[3] = 1; // B3
    this.#survival[2] = 1; // S23
    this.#survival[3] = 1;
  }

  get generation() {
    return this.#generation;
  }

  get population() {
    return this.#live.size;
  }

  /** Cells born in the most recent generation step. */
  get lastBirths() {
    return this.#lastBirths;
  }

  /** Cells that died in the most recent generation step. */
  get lastDeaths() {
    return this.#lastDeaths;
  }

  get canUndo() {
    return this.#undoStack.length > 0;
  }

  /** Current rule in normalized form, e.g. "B3/S23". */
  get rule() {
    return `B${ruleDigits(this.#birth)}/S${ruleDigits(this.#survival)}`;
  }

  /**
   * Apply a Life-like rule string. Accepts "B3/S23", "S23/B3" and "3/23"
   * (birth/survival) case-insensitively. Invalid input changes nothing.
   * @returns {boolean} true when valid and applied
   */
  setRule(ruleStr) {
    const parsed = parseLifeRule(ruleStr);
    if (!parsed) return false;
    this.#birth = parsed.birth;
    this.#survival = parsed.survival;
    return true;
  }

  /**
   * Order-independent 32-bit hash of the live set (sum and xor of a mixed
   * hash of each key), for still-life / oscillator detection.
   */
  getStateHash() {
    let sum = 0;
    let xor = 0;
    for (const key of this.#live) {
      const m = mixKey(key);
      sum = (sum + m) | 0;
      xor ^= m;
    }
    const pop = this.#live.size | 0;
    return (Math.imul(sum, 0x01000193) ^ Math.imul(xor, 0x85ebca6b) ^ pop) >>> 0;
  }

  /** @returns {0 | 1} 0 for dead or out-of-range cells */
  getCell(x, y) {
    const key = packKey(Math.trunc(x), Math.trunc(y));
    return key !== -1 && this.#live.has(key) ? 1 : 0;
  }

  /** Whether a live cell has died here since the last clear / randomize. */
  hasDied(x, y) {
    const key = packKey(Math.trunc(x), Math.trunc(y));
    return key !== -1 && this.#died.has(key) ? 1 : 0;
  }

  /**
   * Set a single cell. Out-of-range coordinates are ignored.
   * @returns {boolean} whether the coordinates were valid
   */
  setCell(x, y, val) {
    const key = packKey(Math.trunc(x), Math.trunc(y));
    if (key === -1) return false;
    if (val) {
      this.#live.add(key);
    } else if (this.#live.delete(key)) {
      this.#markDied(key);
    }
    return true;
  }

  /** Flip a cell. @returns {0 | 1} the new value (0 when out of range) */
  toggleCell(x, y) {
    const key = packKey(Math.trunc(x), Math.trunc(y));
    if (key === -1) return 0;
    if (this.#live.delete(key)) {
      this.#markDied(key);
      return 0;
    }
    this.#live.add(key);
    return 1;
  }

  #markDied(key, gen = this.#generation) {
    const died = this.#died;
    died.delete(key); // re-insert so it moves to the newest end
    died.set(key, gen);
    if (died.size > MAX_DIED) {
      // Sets iterate in insertion order: drop the oldest tenth.
      let drop = Math.ceil(MAX_DIED / 10);
      for (const old of died.keys()) {
        died.delete(old);
        if (--drop <= 0) break;
      }
    }
  }

  /**
   * Advance one or more generations. One undo snapshot is pushed per call.
   * @returns {number} the new generation number
   */
  step(count = 1) {
    let n = Math.trunc(Number(count));
    if (!Number.isFinite(n) || n < 1) n = 1;
    this.#pushUndo();
    for (let i = 0; i < n; i++) this.#stepOnce();
    return this.#generation;
  }

  #stepOnce() {
    const live = this.#live;
    const birth = this.#birth;
    const survival = this.#survival;

    /** @type {Map<number, number>} */
    const counts = new Map();
    for (const key of live) {
      const x = Math.floor(key / SPAN);
      const y = key - x * SPAN;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= SPAN) continue;
        const base = nx * SPAN;
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue;
          const ny = y + dy;
          if (ny < 0 || ny >= SPAN) continue;
          const nk = base + ny;
          counts.set(nk, (counts.get(nk) || 0) + 1);
        }
      }
    }

    const next = new Set();
    let births = 0;
    for (const [key, n] of counts) {
      if (live.has(key)) {
        if (survival[n] === 1) next.add(key);
      } else if (birth[n] === 1) {
        next.add(key);
        births++;
      }
    }
    // Live cells with zero neighbours never appear in `counts`.
    if (survival[0] === 1) {
      for (const key of live) if (!counts.has(key)) next.add(key);
    }

    let deaths = 0;
    for (const key of live) {
      if (!next.has(key)) {
        this.#markDied(key, this.#generation + 1); // dead as of the next generation
        deaths++;
      }
    }

    this.#live = next;
    this.#lastBirths = births;
    this.#lastDeaths = deaths;
    this.#generation++;
  }

  /** Push one undo snapshot (for external multi-cell edits). */
  pushUndo() {
    this.#pushUndo();
  }

  #pushUndo() {
    this.#undoStack.push({
      live: cloneSet(this.#live),
      died: cloneMap(this.#died),
      generation: this.#generation,
    });
    if (this.#undoStack.length > MAX_UNDO) this.#undoStack.shift();
  }

  /** Restore the most recent undo snapshot. @returns {boolean} */
  undo() {
    const snapshot = this.#undoStack.pop();
    if (!snapshot) return false;
    this.#live = snapshot.live;
    this.#died = snapshot.died;
    this.#generation = snapshot.generation;
    return true;
  }

  /**
   * Restore the initial snapshot (state after the last loadPattern() or
   * randomize()) and rewind to generation 0. Discards undo history.
   */
  reset() {
    const snapshot = this.#initialSnapshot;
    if (!snapshot) return false;
    this.#live = cloneSet(snapshot.live);
    this.#died = cloneMap(snapshot.died);
    this.#generation = 0;
    this.#lastBirths = 0;
    this.#lastDeaths = 0;
    this.#undoStack.length = 0;
    return true;
  }

  /**
   * Replace the whole board with a list of [x, y] cells at generation 0.
   */
  setInitialState(cells) {
    this.#live = new Set();
    this.#died = new Map();
    for (const cell of cells || []) {
      const key = packKey(Math.trunc(cell[0]), Math.trunc(cell[1]));
      if (key !== -1) this.#live.add(key);
    }
    this.#generation = 0;
    this.#lastBirths = 0;
    this.#lastDeaths = 0;
    this.#undoStack.length = 0;
    this.#captureInitial();
    return true;
  }

  /** Bounding box of all live cells, or null when empty. */
  getBoundingBox() {
    if (this.#live.size === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const key of this.#live) {
      const x = keyX(key);
      const y = keyY(key);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  #captureInitial() {
    this.#initialSnapshot = { live: cloneSet(this.#live), died: cloneMap(this.#died) };
  }

  /** Clear the universe and reset the generation counter and history. */
  clear() {
    this.#live = new Set();
    this.#died = new Map();
    this.#generation = 0;
    this.#lastBirths = 0;
    this.#lastDeaths = 0;
    this.#undoStack.length = 0;
    this.#initialSnapshot = null;
  }

  /**
   * Clear the board and fill the given region with random live cells.
   * @param {number} [density=0.28]
   * @param {{ minX: number, minY: number, maxX: number, maxY: number }} [region]
   *   inclusive cell bounds (default: a 64x48 box at the origin)
   */
  randomize(density = 0.28, region = { minX: 0, minY: 0, maxX: 63, maxY: 47 }) {
    const d = Math.min(1, Math.max(0, Number(density) || 0));
    this.#live = new Set();
    this.#died = new Map();
    const x0 = Math.floor(region.minX);
    const x1 = Math.floor(region.maxX);
    const y0 = Math.floor(region.minY);
    const y1 = Math.floor(region.maxY);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (Math.random() < d) {
          const key = packKey(x, y);
          if (key !== -1) this.#live.add(key);
        }
      }
    }
    this.#generation = 0;
    this.#lastBirths = 0;
    this.#lastDeaths = 0;
    this.#undoStack.length = 0;
    this.#captureInitial();
  }

  /**
   * Stamp a pattern onto the board. The prior state can be undone.
   * @param {Iterable<[number, number]>} cells coordinates relative to origin
   * @returns {number} how many cells were newly brought to life
   */
  loadPattern(cells, originX, originY) {
    this.#pushUndo();
    const ox = Math.trunc(originX) || 0;
    const oy = Math.trunc(originY) || 0;
    let born = 0;
    for (const cell of cells) {
      if (!cell) continue;
      const key = packKey(ox + Math.trunc(cell[0]), oy + Math.trunc(cell[1]));
      if (key === -1 || this.#live.has(key)) continue;
      this.#live.add(key);
      born++;
    }
    this.#captureInitial();
    return born;
  }

  /** Iterate live cells as [x, y]. */
  *liveCells() {
    for (const key of this.#live) yield [keyX(key), keyY(key)];
  }

  /** Iterate cells where a live cell has died (may include live cells). */
  *diedCells() {
    for (const key of this.#died.keys()) yield [keyX(key), keyY(key)];
  }

  /** Call fn(x, y) for every live cell (fast path for the renderer). */
  forEachLive(fn) {
    for (const key of this.#live) {
      const x = Math.floor(key / SPAN);
      fn(x - OFFSET, key - x * SPAN - OFFSET);
    }
  }

  /** Call fn(x, y, deathGen) for every death mark that is not currently alive. */
  forEachDied(fn) {
    const live = this.#live;
    for (const [key, gen] of this.#died) {
      if (live.has(key)) continue;
      const x = Math.floor(key / SPAN);
      fn(x - OFFSET, key - x * SPAN - OFFSET, gen);
    }
  }
}

/** Render a 9-entry lookup table as its digit string, e.g. "23". */
function ruleDigits(table) {
  let out = '';
  for (let i = 0; i < table.length; i++) {
    if (table[i] === 1) out += i;
  }
  return out;
}

/**
 * Parse "B<d>/S<d>", "S<d>/B<d>" or "<d>/<d>" (birth/survival).
 * @returns {{ birth: Uint8Array, survival: Uint8Array } | null}
 */
function parseLifeRule(input) {
  if (typeof input !== 'string') return null;
  const s = input.replace(/\s+/g, '').toUpperCase();
  if (!s) return null;

  let birthDigits;
  let survivalDigits;
  let m;
  if ((m = /^B([0-8]*)\/S([0-8]*)$/.exec(s))) {
    birthDigits = m[1];
    survivalDigits = m[2];
  } else if ((m = /^S([0-8]*)\/B([0-8]*)$/.exec(s))) {
    survivalDigits = m[1];
    birthDigits = m[2];
  } else if ((m = /^([0-8]*)\/([0-8]*)$/.exec(s))) {
    birthDigits = m[1];
    survivalDigits = m[2];
  } else {
    return null;
  }

  const birth = new Uint8Array(9);
  const survival = new Uint8Array(9);
  for (const ch of birthDigits) birth[ch.charCodeAt(0) - 48] = 1;
  for (const ch of survivalDigits) survival[ch.charCodeAt(0) - 48] = 1;
  return { birth, survival };
}
