/**
 * PixelRenderer — crisp 8-bit black & white rendering with an infinite camera.
 *
 * The canvas fills its container. The camera is (camX, camY), the world cell
 * coordinate shown at the canvas's top-left, plus cellSize in CSS pixels.
 *
 * Palette:
 *   normal   -> background #000000, live cells #FFFFFF
 *   inverted -> light mode: paper #F2EFE6, live cells #1B1B1B
 */

const PALETTE = {
  normal: { background: '#000000', foreground: '#FFFFFF' },
  inverted: { background: '#F2EFE6', foreground: '#1B1B1B' }, // light mode
};

export const MIN_CELL_SIZE = 1;
export const MAX_CELL_SIZE = 64;

/** Death glow: opacity starts at PEAK, decays (time constant TAU generations) to REST. */
const DEATH_PEAK = 0.6;
const DEATH_REST = 0.18;
const DEATH_TAU = 4;

/** Cells are inset to leave room for gridlines at or above this many device px. */
const GRID_MIN_DEVICE_CELL = 6;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class PixelRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{cellSize?: number, inverted?: boolean, showGrid?: boolean,
   *   scanlines?: boolean, showDeaths?: boolean}} [options]
   */
  constructor(
    canvas,
    { cellSize = 14, inverted = false, showGrid = true, scanlines = true, showDeaths = true } = {},
  ) {
    if (!canvas) throw new Error('PixelRenderer requires a canvas element');
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    if (!this.ctx) throw new Error('PixelRenderer could not acquire a 2D context');

    this.cellSize = clamp(cellSize, MIN_CELL_SIZE, MAX_CELL_SIZE);
    this.inverted = Boolean(inverted);
    this.showGrid = Boolean(showGrid);
    this.scanlines = Boolean(scanlines);
    this.showDeaths = Boolean(showDeaths);

    this.camX = 0;
    this.camY = 0;
    this.width = 0; // CSS px
    this.height = 0;
    this.dpr = 1;

    this.container = canvas.parentElement || canvas;
    this._observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      this._observer = new ResizeObserver(() => this.resizeToContainer());
      this._observer.observe(this.container);
    }
    this.resizeToContainer();
  }

  /** Match the backing store to the container size and device pixel ratio. */
  resizeToContainer() {
    const w = Math.max(1, Math.floor(this.container.clientWidth));
    const h = Math.max(1, Math.floor(this.container.clientHeight));
    const dpr = window.devicePixelRatio || 1;
    if (w === this.width && h === this.height && dpr === this.dpr) return false;
    // Keep the world point at the viewport centre fixed across resizes.
    const hadSize = this.width > 0 && this.height > 0;
    const cx = this.camX + this.width / 2 / this.cellSize;
    const cy = this.camY + this.height / 2 / this.cellSize;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (hadSize) {
      this.camX = cx - w / 2 / this.cellSize;
      this.camY = cy - h / 2 / this.cellSize;
    }
    return true;
  }

  /**
   * Update rendering options. Only provided keys are changed.
   */
  setOptions({ cellSize, inverted, showGrid, scanlines, showDeaths } = {}) {
    if (typeof cellSize === 'number' && Number.isFinite(cellSize)) {
      this.zoomAt(cellSize / this.cellSize, this.width / 2, this.height / 2);
    }
    if (typeof inverted === 'boolean') this.inverted = inverted;
    if (typeof showGrid === 'boolean') this.showGrid = showGrid;
    if (typeof scanlines === 'boolean') this.scanlines = scanlines;
    if (typeof showDeaths === 'boolean') this.showDeaths = showDeaths;
    return this;
  }

  /** Zoom by `factor`, keeping the world point under (screenX, screenY) fixed. */
  zoomAt(factor, screenX = this.width / 2, screenY = this.height / 2) {
    const next = clamp(this.cellSize * factor, MIN_CELL_SIZE, MAX_CELL_SIZE);
    if (next === this.cellSize) return this.cellSize;
    const wx = this.camX + screenX / this.cellSize;
    const wy = this.camY + screenY / this.cellSize;
    this.cellSize = next;
    this.camX = wx - screenX / next;
    this.camY = wy - screenY / next;
    return next;
  }

  /** Set an absolute cell size around the viewport centre. */
  setCellSize(size) {
    return this.zoomAt(clamp(size, MIN_CELL_SIZE, MAX_CELL_SIZE) / this.cellSize);
  }

  /** Shift the view by (dx, dy) screen pixels (positive = view moves right/down). */
  panBy(dxPx, dyPx) {
    this.camX += dxPx / this.cellSize;
    this.camY += dyPx / this.cellSize;
    return this;
  }

  /** Centre the viewport on a world position (cell units). */
  centerOn(x, y) {
    this.camX = x - this.width / 2 / this.cellSize;
    this.camY = y - this.height / 2 / this.cellSize;
    return this;
  }

  /** The world coordinate (cell units, fractional) at the viewport centre. */
  getCenter() {
    return {
      x: this.camX + this.width / 2 / this.cellSize,
      y: this.camY + this.height / 2 / this.cellSize,
    };
  }

  /** Visible world rectangle in cell units. */
  getVisibleRect() {
    return {
      minX: this.camX,
      minY: this.camY,
      maxX: this.camX + this.width / this.cellSize,
      maxY: this.camY + this.height / this.cellSize,
    };
  }

  /** Fit a bounding box in view with a margin, at any zoom in range. */
  fitToBounds(bbox) {
    const w = Math.max(1, bbox.width ?? bbox.maxX - bbox.minX + 1);
    const h = Math.max(1, bbox.height ?? bbox.maxY - bbox.minY + 1);
    const margin = 4;
    const size = Math.min(this.width / (w + margin * 2), this.height / (h + margin * 2));
    // Prefer whole-pixel cells at larger sizes so the grid stays crisp.
    this.cellSize = clamp(size >= 2 ? Math.floor(size) : size, MIN_CELL_SIZE, MAX_CELL_SIZE);
    this.centerOn(bbox.minX + w / 2, bbox.minY + h / 2);
    return this.cellSize;
  }

  /** Show an empty board with the origin centred at the given cell size. */
  resetView(cellSize = 14) {
    this.cellSize = clamp(cellSize, MIN_CELL_SIZE, MAX_CELL_SIZE);
    this.centerOn(0, 0);
    return this;
  }

  /** Map client (page) coordinates to a world cell. No bounds clipping. */
  screenToCell(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: Math.floor(this.camX + (clientX - rect.left) / this.cellSize),
      y: Math.floor(this.camY + (clientY - rect.top) / this.cellSize),
    };
  }

  getCellFromEvent(event) {
    return this.screenToCell(event.clientX, event.clientY);
  }

  /**
   * Render one frame. Everything is drawn in whole device pixels (no canvas
   * transform) so edges stay crisp at any zoom and display scaling.
   * @param {object} engine needs forEachLive(fn) (and forEachDied(fn) for death marks)
   * @param {{cells: Array<[number, number]>, x:number, y:number}|null} [ghost]
   * @param {{x:number, y:number, w:number, h:number}|null} [selection]
   * @param {number} [phase] 0..1, how far the clock is toward the next step
   */
  render(engine, ghost = null, selection = null, phase = 0) {
    this.resizeToContainer();
    const { ctx, cellSize, width, height, dpr, camX, camY } = this;
    const { background, foreground } = PALETTE[this.inverted ? 'inverted' : 'normal'];
    const W = this.canvas.width;
    const H = this.canvas.height;
    const s = cellSize * dpr; // device px per cell

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);

    const minX = Math.floor(camX) - 1;
    const minY = Math.floor(camY) - 1;
    const maxX = Math.ceil(camX + width / cellSize) + 1;
    const maxY = Math.ceil(camY + height / cellSize) + 1;

    const inset = this.showGrid && s >= GRID_MIN_DEVICE_CELL ? 1 : 0;
    // Adjacent cells share the same rounded edge, so they tile exactly.
    const fillCell = (x, y) => {
      const x0 = Math.round((x - camX) * s);
      const x1 = Math.round((x + 1 - camX) * s);
      const y0 = Math.round((y - camY) * s);
      const y1 = Math.round((y + 1 - camY) * s);
      const w = x1 - x0 - inset * 2;
      const h = y1 - y0 - inset * 2;
      if (w > 0 && h > 0) ctx.fillRect(x0 + inset, y0 + inset, w, h);
    };

    ctx.fillStyle = foreground;

    if (this.showDeaths && typeof engine.forEachDied === 'function') {
      const gen = engine.generation;
      let current = -1;
      engine.forEachDied((x, y, deathGen) => {
        if (x < minX || x > maxX || y < minY || y > maxY) return;
        const age = Math.max(0, gen - deathGen + phase);
        const alpha = DEATH_REST + (DEATH_PEAK - DEATH_REST) * Math.exp(-age / DEATH_TAU);
        // Quantise so globalAlpha rarely changes (cells iterate roughly by age).
        const bucket = Math.round(alpha * 40);
        if (bucket !== current) {
          current = bucket;
          ctx.globalAlpha = bucket / 40;
        }
        fillCell(x, y);
      });
      ctx.globalAlpha = 1;
    }

    engine.forEachLive((x, y) => {
      if (x < minX || x > maxX || y < minY || y > maxY) return;
      fillCell(x, y);
    });

    if (this.showGrid) this._drawGrid(foreground);

    if (ghost) this._drawGhost(ghost, foreground);
    if (selection) this._drawSelection(selection, foreground);

    if (this.scanlines) this._drawScanlines(foreground);
  }

  /**
   * Solid 1-device-px gridlines on exact cell borders. Minor lines fade in with
   * zoom; major lines (every 8 cells, fixed in the world) stay visible further out.
   */
  _drawGrid(foreground) {
    const { ctx, cellSize, dpr, camX, camY } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const s = cellSize * dpr;
    const minorAlpha = 0.12 * clamp((cellSize - 6) / 14, 0, 1);
    const majorAlpha = cellSize >= 2 ? 0.1 + 0.08 * clamp((cellSize - 2) / 10, 0, 1) : 0;
    if (minorAlpha <= 0 && majorAlpha <= 0) return;

    ctx.save();
    ctx.fillStyle = foreground;
    const axis = (cam, extent, vertical) => {
      let prev = -Infinity;
      for (let g = Math.ceil(cam); ; g++) {
        const p = Math.round((g - cam) * s);
        if (p >= extent) break;
        const alpha = g % 8 === 0 ? majorAlpha : minorAlpha;
        if (alpha <= 0 || p - prev < 3) continue;
        prev = p;
        ctx.globalAlpha = alpha;
        if (vertical) ctx.fillRect(p, 0, 1, H);
        else ctx.fillRect(0, p, W, 1);
      }
    };
    axis(camX, W, true);
    axis(camY, H, false);
    ctx.restore();
  }

  /** Checkerboard/outline preview of a pattern at (x, y), in device pixels. */
  _drawGhost(ghost, foreground) {
    const { ctx, cellSize, camX, camY, dpr } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const sc = cellSize * dpr;
    const cells = Array.isArray(ghost.cells) ? ghost.cells : [];
    const ox = Math.round(ghost.x ?? 0);
    const oy = Math.round(ghost.y ?? 0);

    ctx.save();
    ctx.fillStyle = foreground;
    const inset = sc > 2 * dpr ? 1 : 0;
    for (let i = 0; i < cells.length; i += 1) {
      const [dx, dy] = cells[i];
      const x0 = Math.round((ox + dx - camX) * sc);
      const x1 = Math.round((ox + dx + 1 - camX) * sc);
      const y0 = Math.round((oy + dy - camY) * sc);
      const y1 = Math.round((oy + dy + 1 - camY) * sc);
      if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) continue;
      const w = Math.max(1, x1 - x0);
      const h = Math.max(1, y1 - y0);
      if ((dx + dy) % 2 === 0 || sc < 4 * dpr) {
        ctx.globalAlpha = 0.55;
        ctx.fillRect(x0 + inset, y0 + inset, Math.max(1, w - inset * 2), Math.max(1, h - inset * 2));
      } else {
        const t = Math.max(1, Math.round(dpr));
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x0, y0, w, t);
        ctx.fillRect(x0, y1 - t, w, t);
        ctx.fillRect(x0, y0, t, h);
        ctx.fillRect(x1 - t, y0, t, h);
      }
    }
    ctx.restore();
  }

  /** Dashed marquee for a world-coordinate selection, in device pixels. */
  _drawSelection(selection, foreground) {
    const { ctx, cellSize, camX, camY, dpr } = this;
    const w = Math.max(0, Math.round(selection.w ?? 0));
    const h = Math.max(0, Math.round(selection.h ?? 0));
    if (w === 0 || h === 0) return;
    const sc = cellSize * dpr;
    const sx = selection.x ?? 0;
    const sy = selection.y ?? 0;
    const x0 = Math.round((sx - camX) * sc);
    const y0 = Math.round((sy - camY) * sc);
    const pw = Math.round((sx + w - camX) * sc) - x0;
    const ph = Math.round((sy + h - camY) * sc) - y0;
    const lw = Math.max(1, Math.round(2 * dpr));
    const dash = Math.max(2, Math.round(4 * dpr));

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = foreground;
    ctx.fillRect(x0, y0, pw, ph);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = foreground;
    ctx.lineWidth = lw;
    ctx.setLineDash([dash, dash]);
    ctx.strokeRect(x0 + lw / 2, y0 + lw / 2, pw - lw, ph - lw);
    ctx.restore();
  }

  /** Faint scanlines: whole device pixels, period 3x thickness (never 1-on/1-off). */
  _drawScanlines(foreground) {
    const { ctx, dpr } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const t = Math.max(1, Math.round(dpr));
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = foreground;
    for (let y = t; y < H; y += 3 * t) ctx.fillRect(0, y, W, t);
    ctx.restore();
  }
}

export default PixelRenderer;
