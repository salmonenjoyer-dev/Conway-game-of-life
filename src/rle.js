/**
 * ConwayLife.com pattern text formats: RLE, plaintext (.cells) and Life 1.06.
 *
 * Coordinates are screen-oriented (+x right, +y down). `parsePatternText`
 * normalizes every result so the top-left live cell sits at (0, 0), and the
 * geometry transforms re-normalize their output the same way. All parsed
 * cell lists are deduplicated and sorted by (y, x).
 *
 * Zero dependencies — a pure ES module.
 */

/** @typedef {{ name: string, rule: string | null, cells: Array<[number, number]>, width: number, height: number }} PatternResult */

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

/**
 * Drop invalid/duplicate cells and compute the tight bounding box.
 * @param {Iterable<[number, number]>} cells
 * @returns {{ cells: Array<[number, number]>, minX: number, minY: number, maxX: number, maxY: number }}
 */
function normalizeCells(cells) {
  const seen = new Set();
  const unique = [];
  for (const cell of cells) {
    if (!cell || cell.length < 2) continue;
    const x = Math.trunc(Number(cell[0]));
    const y = Math.trunc(Number(cell[1]));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push([x, y]);
  }

  if (unique.length === 0) {
    return { cells: unique, minX: 0, minY: 0, maxX: -1, maxY: -1 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of unique) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { cells: unique, minX, minY, maxX, maxY };
}

/**
 * Shift cells so their bounding box starts at (0, 0) and sort by (y, x).
 * @param {Iterable<[number, number]>} cells
 * @returns {{ cells: Array<[number, number]>, width: number, height: number }}
 */
function shiftCells(cells) {
  const { cells: unique, minX, minY, maxX, maxY } = normalizeCells(cells);
  if (unique.length === 0) return { cells: [], width: 0, height: 0 };
  const shifted = unique.map(([x, y]) => [x - minX, y - minY]);
  shifted.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return { cells: shifted, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * Assemble the common result shape shared by every parser.
 * @param {Iterable<[number, number]>} cells
 * @param {string | null | undefined} name
 * @param {string | null | undefined} rule
 * @returns {PatternResult}
 */
function buildResult(cells, name, rule) {
  const { cells: shifted, width, height } = shiftCells(cells);
  return { name: name || 'Pattern', rule: rule || null, cells: shifted, width, height };
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** `x = 3, y = 3, rule = B3/S23` — rule is optional. */
const HEADER_LINE_RE = /^x\s*=\s*(\d+)\s*,\s*y\s*=\s*(\d+)\s*(?:,\s*rule\s*=\s*([^\s,]+))?/i;

const LIFE106_RE = /^#\s*Life\s*1\.06\b/i;

/** Data-line characters of a (possibly header-less) RLE body. */
const RLE_DATA_RE = /^[0-9bo$!]+$/i;

/**
 * Parse pattern text in any supported format: RLE, plaintext (.cells) or
 * Life 1.06. The format is auto-detected:
 *  - Life 1.06: first line is `#Life 1.06`
 *  - RLE: has an `x = W, y = H` header line (or is a bare RLE body)
 *  - Plaintext: anything else (`!` comments, `.`/`O`/`*`/`#` cells)
 *
 * @param {string} text
 * @returns {PatternResult}
 */
export function parsePatternText(text) {
  const lines = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  const first = lines.find((line) => line.trim() !== '');
  if (first === undefined) return buildResult([], null, null);
  if (LIFE106_RE.test(first.trim())) return parseLife106(lines);
  if (looksLikeRLE(lines)) return parseRLE(lines);
  return parsePlaintext(lines);
}

/** @param {string[]} lines */
function looksLikeRLE(lines) {
  let sawData = false;
  let sawTerminator = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;
    if (HEADER_LINE_RE.test(line)) return true;
    if (line[0] === '#' || line[0] === '!') continue;
    if (!RLE_DATA_RE.test(line)) return false;
    sawData = true;
    if (line.includes('$') || line.includes('!')) sawTerminator = true;
  }
  return sawData && sawTerminator;
}

/**
 * Parse a standard ConwayLife.com RLE file.
 * @param {string[]} lines
 * @returns {PatternResult}
 */
function parseRLE(lines) {
  let name = null;
  let rule = null;
  const dataLines = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;

    if (line[0] === '#') {
      if (name === null && /^#N/i.test(line)) {
        name = line.slice(2).trim();
      } else if (rule === null && /^#R(?:ULE)?/i.test(line)) {
        rule = line.replace(/^#R(?:ULE)?[\s:=]*/i, '').trim();
      }
      // #C, #O, #P, ... are comments/position hints — ignored.
      continue;
    }

    const header = HEADER_LINE_RE.exec(line);
    if (header) {
      if (rule === null && header[3]) rule = header[3].trim();
      continue;
    }

    dataLines.push(line);
  }

  return buildResult(parseRLEData(dataLines.join('')), name, rule);
}

/**
 * Decode an RLE body: run counts, `b`/`o` cells, `$` row terminators, `!` end.
 * Whitespace is ignored; parsing stops at `!`.
 * @param {string} data
 * @returns {Array<[number, number]>}
 */
function parseRLEData(data) {
  const body = data.replace(/\s+/g, '');
  const cells = [];
  let x = 0;
  let y = 0;
  let count = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '!') break;
    if (ch >= '0' && ch <= '9') {
      count = count * 10 + (ch.charCodeAt(0) - 48);
      continue;
    }
    const run = count || 1;
    count = 0;
    if (ch === '$') {
      y += run;
      x = 0;
    } else if (ch === 'b' || ch === 'B') {
      x += run;
    } else if (ch === 'o' || ch === 'O') {
      for (let k = 0; k < run; k++) cells.push([x + k, y]);
      x += run;
    }
    // Anything else is junk — ignored.
  }

  return cells;
}

/**
 * Parse a plaintext (.cells) file: `!` lines are comments (`!Name:` names the
 * pattern), `.` is dead, `O`/`*`/`#` are alive.
 * @param {string[]} lines
 * @returns {PatternResult}
 */
function parsePlaintext(lines) {
  let name = null;
  const cells = [];

  lines.forEach((raw, y) => {
    const line = raw.trimEnd();
    if (line.trim() === '') return;

    if (line.trimStart().startsWith('!')) {
      const m = /^!\s*Name\s*:\s*(.*)$/i.exec(line.trimStart());
      if (m && name === null) name = m[1].trim();
      return;
    }

    for (let x = 0; x < line.length; x++) {
      const ch = line[x];
      if (ch === 'O' || ch === '*' || ch === '#') cells.push([x, y]);
    }
  });

  return buildResult(cells, name, null);
}

/**
 * Parse a Life 1.06 file: `#Life 1.06` header, `#` comment lines and one or
 * more `x y` coordinate pairs per line.
 * @param {string[]} lines
 * @returns {PatternResult}
 */
function parseLife106(lines) {
  let name = null;
  const cells = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;
    if (line[0] === '#') {
      if (name === null && /^#N/i.test(line)) name = line.slice(2).trim();
      continue;
    }
    const nums = line.match(/-?\d+/g);
    if (!nums) continue;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      cells.push([Number(nums[i]), Number(nums[i + 1])]);
    }
  }

  return buildResult(cells, name, null);
}

// ---------------------------------------------------------------------------
// Exporters
// ---------------------------------------------------------------------------

/**
 * Collect the live cells of an engine and return them normalized.
 * Accepts an engine exposing `liveCells()` (sparse, unbounded universe).
 * @param {object} engine
 * @returns {{ cells: Array<[number, number]>, width: number, height: number }}
 */
function collectEngineCells(engine) {
  if (!engine || typeof engine.liveCells !== 'function') {
    return { cells: [], width: 0, height: 0 };
  }
  return shiftCells(Array.from(engine.liveCells()));
}

/**
 * Encode normalized cells as RLE tokens (run counts, `b`/`o`, `$`, `!`).
 * @param {Array<[number, number]>} cells normalized cells
 * @param {number} width
 * @param {number} height
 * @returns {string[]}
 */
function encodeRLETokens(cells, width, height) {
  const live = new Set(cells.map(([x, y]) => y * width + x));
  const tokens = [];
  let prevRow = -1;

  for (let y = 0; y < height; y++) {
    let hasLive = false;
    for (let x = 0; x < width; x++) {
      if (live.has(y * width + x)) {
        hasLive = true;
        break;
      }
    }
    if (!hasLive) continue;

    if (prevRow !== -1) {
      const gap = y - prevRow;
      tokens.push(gap > 1 ? `${gap}$` : '$');
    }

    let x = 0;
    while (x < width) {
      const alive = live.has(y * width + x);
      let run = 1;
      while (x + run < width && live.has(y * width + (x + run)) === alive) run++;
      tokens.push(run > 1 ? `${run}${alive ? 'o' : 'b'}` : alive ? 'o' : 'b');
      x += run;
    }
    prevRow = y;
  }

  tokens.push('!');
  return tokens;
}

/**
 * Join tokens into lines of at most `maxWidth` characters. Line breaks are
 * legal RLE whitespace, so tokens may be split anywhere.
 * @param {string[]} tokens
 * @param {number} [maxWidth=70]
 */
function wrapTokens(tokens, maxWidth = 70) {
  const lines = [];
  let line = '';
  for (const token of tokens) {
    if (line.length > 0 && line.length + token.length > maxWidth) {
      lines.push(line);
      line = '';
    }
    line += token;
  }
  if (line.length > 0) lines.push(line);
  return lines.join('\n');
}

/**
 * Export the bounding box of live cells in `engine` as a ConwayLife.com RLE
 * string: `#N` name line, `x = W, y = H, rule = ...` header and a body wrapped
 * at ~70 characters, ending with `!`.
 *
 * @param {object} engine any object with `liveCells()` and `rule`
 * @param {{ name?: string }} [options]
 * @returns {string}
 */
export function exportRLE(engine, options = {}) {
  const name = (options && options.name) || 'Pattern';
  const { cells, width, height } = collectEngineCells(engine);
  const rule = engine && engine.rule ? String(engine.rule) : 'B3/S23';
  const body = wrapTokens(encodeRLETokens(cells, width, height), 70);
  return `#N ${name}\nx = ${width}, y = ${height}, rule = ${rule}\n${body}\n`;
}

/**
 * Export the bounding box of live cells in `engine` as a plaintext (.cells)
 * string: `!Name: ...` header followed by `.`/`O` rows.
 *
 * @param {object} engine any object with `liveCells()` and `rule`
 * @param {{ name?: string }} [options]
 * @returns {string}
 */
export function exportPlaintext(engine, options = {}) {
  const name = (options && options.name) || 'Pattern';
  const { cells, width, height } = collectEngineCells(engine);
  const lines = [`!Name: ${name}`];

  if (width > 0) {
    const live = new Set(cells.map(([x, y]) => y * width + x));
    for (let y = 0; y < height; y++) {
      let row = '';
      for (let x = 0; x < width; x++) {
        row += live.has(y * width + x) ? 'O' : '.';
      }
      lines.push(row);
    }
  }

  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Geometry transforms
// ---------------------------------------------------------------------------

/**
 * Rotate cells 90 degrees clockwise.
 * @param {Iterable<[number, number]>} cells
 * @returns {Array<[number, number]>} normalized cells
 */
export function rotateCellsCW(cells) {
  const { cells: unique, maxY } = normalizeCells(cells);
  if (unique.length === 0) return [];
  return shiftCells(unique.map(([x, y]) => [maxY - y, x])).cells;
}

/**
 * Mirror cells horizontally (left <-> right).
 * @param {Iterable<[number, number]>} cells
 * @returns {Array<[number, number]>} normalized cells
 */
export function flipCellsH(cells) {
  const { cells: unique, minX, maxX } = normalizeCells(cells);
  if (unique.length === 0) return [];
  return shiftCells(unique.map(([x, y]) => [maxX + minX - x, y])).cells;
}

/**
 * Mirror cells vertically (top <-> bottom).
 * @param {Iterable<[number, number]>} cells
 * @returns {Array<[number, number]>} normalized cells
 */
export function flipCellsV(cells) {
  const { cells: unique, minY, maxY } = normalizeCells(cells);
  if (unique.length === 0) return [];
  return shiftCells(unique.map(([x, y]) => [x, maxY + minY - y])).cells;
}
