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

/** Opacity of the mark left behind where a cell died. */
export const DEAD_ALPHA = 0.3;

/** Gridlines are only drawn at or above this cell size (CSS px). */
const GRID_MIN_CELL = 6;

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
   * Render one frame.
   * @param {object} engine needs forEachLive(fn) (and forEachDied(fn) for death marks)
   * @param {{cells: Array<[number, number]>, x:number, y:number}|null} [ghost]
   * @param {{x:number, y:number, w:number, h:number}|null} [selection]
   */
  render(engine, ghost = null, selection = null) {
    this.resizeToContainer();
    const { ctx, cellSize, width, height } = this;
    const { background, foreground } = PALETTE[this.inverted ? 'inverted' : 'normal'];

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);

    const camX = this.camX;
    const camY = this.camY;
    const minX = Math.floor(camX) - 1;
    const minY = Math.floor(camY) - 1;
    const maxX = Math.ceil(camX + width / cellSize) + 1;
    const maxY = Math.ceil(camY + height / cellSize) + 1;

    const inset = this.showGrid && cellSize >= GRID_MIN_CELL ? 1 : 0;
    const size = Math.max(1, Math.round(cellSize) - inset * 2);
    // Snap each cell to whole pixels so edges stay crisp at any fractional zoom.
    const fillCell = (x, y) => {
      const px = Math.round((x - camX) * cellSize);
      const py = Math.round((y - camY) * cellSize);
      const s = cellSize < 4 ? Math.max(1, Math.round((x + 1 - camX) * cellSize) - px) : size;
      const sy = cellSize < 4 ? Math.max(1, Math.round((y + 1 - camY) * cellSize) - py) : size;
      ctx.fillRect(px + inset, py + inset, s, sy);
    };

    ctx.fillStyle = foreground;

    if (this.showDeaths && typeof engine.forEachDied === 'function') {
      ctx.globalAlpha = DEAD_ALPHA;
      engine.forEachDied((x, y) => {
        if (x < minX || x > maxX || y < minY || y > maxY) return;
        fillCell(x, y);
      });
      ctx.globalAlpha = 1;
    }

    engine.forEachLive((x, y) => {
      if (x < minX || x > maxX || y < minY || y > maxY) return;
      fillCell(x, y);
    });

    if (this.showGrid && cellSize >= GRID_MIN_CELL) this._drawGrid(foreground);

    if (ghost) this._drawGhost(ghost, foreground);
    if (selection) this._drawSelection(selection, foreground);

    if (this.scanlines) this._drawScanlines(foreground);
  }

  /** Faint dotted gridlines across the whole visible viewport. */
  _drawGrid(foreground) {
    const { ctx, cellSize, width, height, camX, camY } = this;
    ctx.save();
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = foreground;
    const firstX = Math.ceil(camX);
    const firstY = Math.ceil(camY);
    for (let gx = firstX; (gx - camX) * cellSize < width; gx++) {
      const px = Math.round((gx - camX) * cellSize);
      for (let py = 0; py < height; py += 2) ctx.fillRect(px, py, 1, 1);
    }
    for (let gy = firstY; (gy - camY) * cellSize < height; gy++) {
      const py = Math.round((gy - camY) * cellSize);
      for (let px = 0; px < width; px += 2) ctx.fillRect(px, py, 1, 1);
    }
    ctx.restore();
  }

  /** Checkerboard/outline preview of a pattern at (x, y). */
  _drawGhost(ghost, foreground) {
    const { ctx, cellSize, camX, camY } = this;
    const cells = Array.isArray(ghost.cells) ? ghost.cells : [];
    const ox = Math.round(ghost.x ?? 0);
    const oy = Math.round(ghost.y ?? 0);

    ctx.save();
    ctx.fillStyle = foreground;
    const inset = cellSize > 2 ? 1 : 0;
    for (let i = 0; i < cells.length; i += 1) {
      const [dx, dy] = cells[i];
      const px = Math.round((ox + dx - camX) * cellSize);
      const py = Math.round((oy + dy - camY) * cellSize);
      if (px < -cellSize || py < -cellSize || px > this.width || py > this.height) continue;
      const s = Math.max(1, Math.round(cellSize));
      if ((dx + dy) % 2 === 0 || cellSize < 4) {
        ctx.globalAlpha = 0.55;
        ctx.fillRect(px + inset, py + inset, s - inset * 2, s - inset * 2);
      } else {
        ctx.globalAlpha = 0.35;
        ctx.fillRect(px, py, s, 1);
        ctx.fillRect(px, py + s - 1, s, 1);
        ctx.fillRect(px, py, 1, s);
        ctx.fillRect(px + s - 1, py, 1, s);
      }
    }
    ctx.restore();
  }

  /** Dashed marquee for a world-coordinate selection. */
  _drawSelection(selection, foreground) {
    const { ctx, cellSize, camX, camY } = this;
    const w = Math.max(0, Math.round(selection.w ?? 0));
    const h = Math.max(0, Math.round(selection.h ?? 0));
    if (w === 0 || h === 0) return;
    const px = Math.round(((selection.x ?? 0) - camX) * cellSize);
    const py = Math.round(((selection.y ?? 0) - camY) * cellSize);
    const pw = Math.round(w * cellSize);
    const ph = Math.round(h * cellSize);

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = foreground;
    ctx.fillRect(px, py, pw, ph);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = foreground;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(px + 1, py + 1, pw - 2, ph - 2);
    ctx.restore();
  }

  /** Subtle 1px horizontal scanlines every 2px over the whole canvas. */
  _drawScanlines(foreground) {
    const { ctx, width, height } = this;
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = foreground;
    for (let y = 1; y < height; y += 2) ctx.fillRect(0, y, width, 1);
    ctx.restore();
  }
}

export default PixelRenderer;
