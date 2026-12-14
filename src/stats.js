/**
 * LifeStats — population history, pattern behaviour detection and a pure
 * 8-bit black & white population graph for Conway's Game of Life.
 *
 * One sample is recorded per call to record(engine) (history is capped at
 * maxSamples), and a short state-hash history lets still lifes and
 * oscillators be detected exactly, LifeViewer-style:
 *
 *   population === 0                  -> EXTINCT     (period 0)
 *   state repeats every generation    -> STILL LIFE  (period 1)
 *   state repeats every k generations -> "PERIOD " + k
 *   otherwise                         -> ACTIVE      (no period)
 *
 * The state hash comes from engine.getStateHash().
 * Zero dependencies: this module imports nothing.
 */

/** Coerce an option to a positive integer, falling back when invalid. */
function normalizeCount(value, fallback) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Hash the engine's current state: engine.getStateHash() when available,
 * else 0.
 * @param {*} engine
 * @returns {number | string}
 */
function stateHash(engine) {
  if (typeof engine.getStateHash === 'function') {
    const hash = engine.getStateHash();
    if (hash !== null && hash !== undefined) {
      return typeof hash === 'number' ? hash >>> 0 : hash;
    }
  }
  return 0;
}

export class LifeStats {
  #maxSamples;
  #maxHashWindow;
  /** @type {Array<{ generation: number, population: number, births: number, deaths: number }>} */
  #samples;
  /** @type {Array<number | string>} state hash per sample, aligned with #samples */
  #hashes;
  #peakPopulation;
  #status;
  #detectedPeriod;

  /**
   * @param {{ maxSamples?: number, maxHashWindow?: number }} [options]
   */
  constructor({ maxSamples = 120, maxHashWindow = 64 } = {}) {
    this.#maxSamples = normalizeCount(maxSamples, 120);
    this.#maxHashWindow = normalizeCount(maxHashWindow, 64);
    this.#samples = [];
    this.#hashes = [];
    this.#peakPopulation = 0;
    this.#status = 'ACTIVE';
    this.#detectedPeriod = null;
  }

  get maxSamples() {
    return this.#maxSamples;
  }

  get maxHashWindow() {
    return this.#maxHashWindow;
  }

  get peakPopulation() {
    return this.#peakPopulation;
  }

  get status() {
    return this.#status;
  }

  get detectedPeriod() {
    return this.#detectedPeriod;
  }

  /** The recorded history, oldest first. Read-only view of the buffer. */
  get samples() {
    return this.#samples;
  }

  get sampleCount() {
    return this.#samples.length;
  }

  /**
   * Clear the history and start a fresh tracking run from the engine's
   * current state, which is recorded as the first sample.
   * @param {*} engine
   */
  reset(engine) {
    this.#samples.length = 0;
    this.#hashes.length = 0;
    this.#peakPopulation = engine.population;
    this.#status = 'ACTIVE';
    this.#detectedPeriod = null;
    this.#pushSample(engine);
  }

  /**
   * Append a sample of the engine's current generation and detect whether
   * the pattern has settled into a still life, an oscillator (period <=
   * maxHashWindow), extinction — or is still active.
   * @param {*} engine
   * @returns {{ generation: number, population: number, births: number, deaths: number }}
   *   the recorded sample
   */
  record(engine) {
    const sample = this.#pushSample(engine);
    this.#detect(engine);
    return sample;
  }

  /**
   * Snapshot of the engine's current state for a HUD: population, all-time
   * peak, last step's births/deaths, density %, behaviour status and the
   * live-cell bounding box.
   * @param {*} engine
   * @returns {{
   *   population: number,
   *   peakPopulation: number,
   *   births: number,
   *   deaths: number,
   *   densityPct: number,
   *   status: string,
   *   detectedPeriod: (number | null),
   *   bbox: (object | null),
   * }}
   */
  getSummary(engine) {
    const bbox =
      typeof engine.getBoundingBox === 'function' ? engine.getBoundingBox() : null;
    // Density over the live-cell bounding box (the board itself is infinite).
    const area = bbox ? bbox.width * bbox.height : 0;
    const densityPct = area > 0 ? (engine.population / area) * 100 : 0;
    return {
      population: engine.population,
      peakPopulation: this.#peakPopulation,
      births: engine.lastBirths ?? 0,
      deaths: engine.lastDeaths ?? 0,
      densityPct,
      status: this.#status,
      detectedPeriod: this.#detectedPeriod,
      bbox,
    };
  }

  /**
   * Draw the recent population history as a crisp 1-bit bar chart onto
   * `canvas`. Paper and ink are strictly #000000 / #FFFFFF (`inverted`
   * swaps which is which), axes are 1px lines, every bar sits on whole
   * pixels and smoothing is disabled — nothing gets anti-aliased.
   *
   * @param {HTMLCanvasElement} canvas
   * @param {{ inverted?: boolean }} [options] inverted = white on black
   */
  renderGraph(canvas, { inverted = false } = {}) {
    const ctx =
      canvas && typeof canvas.getContext === 'function'
        ? canvas.getContext('2d')
        : null;
    if (!ctx) return;

    const w = canvas.width | 0;
    const h = canvas.height | 0;
    const ink = inverted ? '#F2EFE6' : '#000000';
    const paper = inverted ? '#1B1B1B' : '#FFFFFF';

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Paper first, then 1px axes along the left and bottom edges.
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = ink;
    if (w > 0 && h > 0) {
      ctx.fillRect(0, 0, 1, h); // y axis (population scale)
      ctx.fillRect(0, h - 1, w, 1); // x axis (generation)
    }

    const plotLeft = 1;
    const plotWidth = w - 2;
    const plotBottom = h - 2;
    const plotHeight = h - 2;

    const count = this.#samples.length;
    if (count === 0 || plotWidth < 1 || plotHeight < 1) {
      ctx.restore();
      return;
    }

    // Normalize bar heights to the tallest sample in the window so the
    // graph stays readable after a one-off population spike.
    let windowMax = 1;
    for (const sample of this.#samples) {
      if (sample.population > windowMax) windowMax = sample.population;
    }

    // One whole-pixel column (or wider) per sample, newest flush right;
    // older samples fall off the left edge once the window is full.
    const barWidth = Math.max(1, Math.floor(plotWidth / this.#maxSamples));
    let barRight = plotLeft + plotWidth - 1;
    ctx.fillStyle = ink;
    for (let i = count - 1; i >= 0; i--) {
      const population = this.#samples[i].population;
      const x = barRight - barWidth + 1;
      if (x < plotLeft) break;
      if (population > 0) {
        const barHeight = Math.max(
          1,
          Math.round((population / windowMax) * plotHeight),
        );
        const y = plotBottom - barHeight + 1;
        ctx.fillRect(x, y, barWidth, barHeight);
      }
      barRight -= barWidth;
    }

    ctx.restore();
  }

  /** Append a sample (and its state hash), enforcing the history cap. */
  #pushSample(engine) {
    const sample = {
      generation: engine.generation,
      population: engine.population,
      births: engine.lastBirths ?? 0,
      deaths: engine.lastDeaths ?? 0,
    };
    this.#samples.push(sample);
    this.#hashes.push(stateHash(engine));
    if (this.#samples.length > this.#maxSamples) {
      this.#samples.shift();
      this.#hashes.shift();
    }
    if (sample.population > this.#peakPopulation) {
      this.#peakPopulation = sample.population;
    }
    return sample;
  }

  /** Re-evaluate status / detectedPeriod from the sample & hash history. */
  #detect(engine) {
    if (engine.population === 0) {
      this.#status = 'EXTINCT';
      this.#detectedPeriod = 0;
      return;
    }

    const lastIndex = this.#samples.length - 1;
    const currentGeneration = this.#samples[lastIndex].generation;
    const currentHash = this.#hashes[lastIndex];

    // Scan backwards so the SMALLEST period wins (a still life also
    // matches at k = 2, 3, 4... but must be reported as period 1).
    for (let i = lastIndex - 1; i >= 0; i--) {
      const k = currentGeneration - this.#samples[i].generation;
      if (k < 1) continue; // same generation recorded twice is not a repeat
      if (k > this.#maxHashWindow) break;
      if (this.#hashes[i] === currentHash) {
        if (k === 1) {
          this.#status = 'STILL LIFE';
          this.#detectedPeriod = 1;
        } else {
          this.#status = `PERIOD ${k}`;
          this.#detectedPeriod = k;
        }
        return;
      }
    }

    this.#status = 'ACTIVE';
    this.#detectedPeriod = null;
  }
}
