/**
 * Selection manager: drag-select a rectangular region of the grid and apply
 * clipboard-style and transform operations (copy, cut, delete, invert,
 * randomize, rotate, flip) to the live cells inside it — the LifeViewer
 * selection workflow.
 *
 * The selection rectangle is stored normalized: `x`/`y` is the top-left
 * corner and `w >= 1, h >= 1`, no matter which direction the drag ran.
 * The clipboard holds `[x, y]` cell pairs normalized to (0, 0) — ready to be
 * stamped back with `engine.loadPattern(clipboard, originX, originY)`.
 *
 * Zero dependencies. The engine argument is any object exposing the
 * GameOfLifeEngine cell surface: `getCell(x, y)`, `setCell(x, y, val)` and
 * `toggleCell(x, y)`. Writes outside the grid are ignored by the engine, so
 * selections may extend past the grid edges safely. Wrap mode is not applied:
 * out-of-bounds cells are simply skipped.
 */

/**
 * @typedef {{ x: number, y: number, w: number, h: number }} SelectionRect
 * @typedef {Array<[number, number]>} CellList
 */

export class SelectionManager {
  /** @type {{ x: number, y: number } | null} start of the drag in progress */
  #anchor = null;
  /** @type {SelectionRect | null} normalized selection, w >= 1, h >= 1 */
  #rect = null;
  /** @type {CellList | null} live cells normalized to (0, 0) */
  #clipboard = null;

  /** The normalized selection rectangle, or null when nothing is selected. */
  get rect() {
    return this.#rect;
  }

  /** Copied live cells normalized to (0, 0), or null when nothing was copied. */
  get clipboard() {
    return this.#clipboard;
  }

  /** Whether a selection currently exists. */
  get hasSelection() {
    return Boolean(this.#rect);
  }

  /**
   * Begin a drag selection anchored at (x, y). The selection starts as a
   * single cell and grows as `update()` is called.
   * @param {number} x
   * @param {number} y
   * @returns {SelectionRect | null} the initial 1x1 selection, or null when
   *   the coordinates are not finite
   */
  start(x, y) {
    const ix = Math.trunc(x);
    const iy = Math.trunc(y);
    if (!Number.isFinite(ix) || !Number.isFinite(iy)) return null;
    this.#anchor = { x: ix, y: iy };
    this.#rect = { x: ix, y: iy, w: 1, h: 1 };
    return this.#rect;
  }

  /**
   * Extend the drag selection from the start anchor to (x, y), normalizing
   * so `x`/`y` is the top-left corner with `w >= 1, h >= 1`.
   * @param {number} x
   * @param {number} y
   * @returns {SelectionRect | null} the updated rect, or null when no drag
   *   is in progress
   */
  update(x, y) {
    if (!this.#anchor) return null;
    const ix = Math.trunc(x);
    const iy = Math.trunc(y);
    if (!Number.isFinite(ix) || !Number.isFinite(iy)) return this.#rect;
    const { x: ax, y: ay } = this.#anchor;
    this.#rect = {
      x: Math.min(ax, ix),
      y: Math.min(ay, iy),
      w: Math.abs(ix - ax) + 1,
      h: Math.abs(iy - ay) + 1,
    };
    return this.#rect;
  }

  /**
   * End the drag. The current rect is kept, so it can still be copied,
   * transformed or cleared.
   * @returns {SelectionRect | null} the final rect, or null when no drag
   *   was in progress
   */
  finish() {
    this.#anchor = null;
    return this.#rect;
  }

  /**
   * Drop the selection (and any drag in progress). The clipboard is kept so
   * a pattern can still be pasted after the selection disappears.
   * @returns {null}
   */
  clear() {
    this.#anchor = null;
    this.#rect = null;
    return null;
  }

  /**
   * Extract the live cells inside the selection, normalized so the
   * selection's top-left corner becomes (0, 0), and store them in the
   * clipboard.
   * @param {object} engine
   * @returns {CellList | null} the clipboard, or null when nothing is selected
   */
  copy(engine) {
    if (!this.#rect || !engine) return null;
    this.#clipboard = this.#liveCellsInRect(engine);
    return this.#clipboard;
  }

  /**
   * Copy the live cells inside the selection, then clear the selection on
   * the engine.
   * @param {object} engine
   * @returns {CellList | null} the clipboard, or null when nothing is selected
   */
  cut(engine) {
    if (!this.copy(engine)) return null;
    this.#clearRect(engine);
    return this.#clipboard;
  }

  /**
   * Clear every cell inside the selection on the engine.
   * @param {object} engine
   * @returns {SelectionRect | null} the rect, or null when nothing is selected
   */
  deleteSelection(engine) {
    if (!this.#rect || !engine) return null;
    this.#clearRect(engine);
    return this.#rect;
  }

  /**
   * Flip every cell inside the selection between alive and dead.
   * @param {object} engine
   * @returns {SelectionRect | null} the rect, or null when nothing is selected
   */
  invertSelection(engine) {
    if (!this.#rect || !engine) return null;
    this.#forEachCell((x, y) => engine.toggleCell(x, y));
    return this.#rect;
  }

  /**
   * Randomize every cell inside the selection.
   * @param {object} engine
   * @param {number} [density=0.35] fraction of cells that become alive (0..1)
   * @returns {SelectionRect | null} the rect, or null when nothing is selected
   */
  randomizeSelection(engine, density = 0.35) {
    if (!this.#rect || !engine) return null;
    const d = Math.min(1, Math.max(0, Number(density) || 0));
    this.#forEachCell((x, y) => engine.setCell(x, y, Math.random() < d));
    return this.#rect;
  }

  /**
   * Rotate the live cells inside the selection 90 degrees clockwise.
   *
   * The cells are extracted, the selection is cleared, and the pattern is
   * rotated about the centre of the rect and written back, snapping to the
   * cell grid. Cells that land outside the rect are dropped (the selection
   * box never grows), so rotating a non-square selection can clip cells.
   * A square selection rotates losslessly: 4 rotations return the original.
   * @param {object} engine
   * @returns {SelectionRect | null} the rect, or null when nothing is selected
   */
  rotateSelectionCW(engine) {
    if (!this.#rect || !engine) return null;
    const cells = this.#liveCellsInRect(engine);
    const { x, y, w, h } = this.#rect;
    this.#clearRect(engine);

    // Rotate about the rect centre: (dx, dy) -> (cx, cy) relative to the
    // centre point ((w-1)/2, (h-1)/2); 90 deg CW maps (cx, cy) to (-cy, cx);
    // back to rect coordinates and snap to the cell grid.
    for (const [dx, dy] of cells) {
      const nx = Math.round((w + h - 2) / 2 - dy);
      const ny = Math.round(dx + (h - w) / 2);
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
        engine.setCell(x + nx, y + ny, 1);
      }
    }
    return this.#rect;
  }

  /**
   * Mirror the cells inside the selection horizontally (left <-> right),
   * in place.
   * @param {object} engine
   * @returns {SelectionRect | null} the rect, or null when nothing is selected
   */
  flipSelectionH(engine) {
    if (!this.#rect || !engine) return null;
    const { x, y, w, h } = this.#rect;
    for (let dy = 0; dy < h; dy++) {
      const rowY = y + dy;
      for (let dx = 0; dx < Math.floor(w / 2); dx++) {
        const lx = x + dx;
        const rx = x + (w - 1 - dx);
        const left = engine.getCell(lx, rowY);
        const right = engine.getCell(rx, rowY);
        if (left === right) continue;
        engine.setCell(lx, rowY, right);
        engine.setCell(rx, rowY, left);
      }
    }
    return this.#rect;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Call `fn(x, y)` for every cell coordinate inside the selection.
   * @param {(x: number, y: number) => void} fn
   */
  #forEachCell(fn) {
    const { x, y, w, h } = this.#rect;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        fn(x + dx, y + dy);
      }
    }
  }

  /**
   * Collect the live cells inside the selection, normalized so the
   * selection's top-left corner is (0, 0).
   * @param {object} engine
   * @returns {CellList}
   */
  #liveCellsInRect(engine) {
    const cells = [];
    const { x, y } = this.#rect;
    this.#forEachCell((cx, cy) => {
      if (engine.getCell(cx, cy) === 1) cells.push([cx - x, cy - y]);
    });
    return cells;
  }

  /** Set every cell inside the selection to dead. */
  #clearRect(engine) {
    this.#forEachCell((x, y) => engine.setCell(x, y, 0));
  }
}
