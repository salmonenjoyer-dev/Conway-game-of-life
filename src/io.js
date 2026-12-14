/**
 * Browser I/O: downloads, drag-and-drop file reading and localStorage
 * bookmarks for the Conway's Game of Life 8-bit edition.
 *
 * Zero dependencies — a pure ES module. Every function degrades gracefully
 * when the environment lacks a DOM or a usable localStorage.
 */

/** localStorage key prefix used for pattern bookmarks. */
const BOOKMARK_PREFIX = 'conway8bit:slot:';

/** File extensions accepted by `readDroppedFile`. */
const PATTERN_EXTENSIONS = ['.rle', '.cells', '.lif', '.txt'];

// ---------------------------------------------------------------------------
// Environment guards
// ---------------------------------------------------------------------------

/**
 * Return the global `localStorage`, or `null` when it is unavailable or
 * throwing (private mode, sandboxed iframes, non-browser runtimes).
 * @returns {Storage | null}
 */
function safeLocalStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Accessing window.localStorage itself can throw — fall through.
  }
  return null;
}

/**
 * Return the global `document`, or `null` outside a browser.
 * @returns {Document | null}
 */
function safeDocument() {
  return typeof document !== 'undefined' ? document : null;
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

/**
 * Trigger a browser download for `blob` under `filename`, then release the
 * object URL again. Returns false when there is no DOM to download into.
 * @param {string} filename
 * @param {Blob} blob
 * @returns {boolean}
 */
function downloadBlob(filename, blob) {
  const doc = safeDocument();
  if (!doc || !doc.createElement || typeof URL === 'undefined') return false;

  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

/**
 * Trigger a browser download of `text` as a file named `filename`.
 * @param {string} filename
 * @param {string} text
 * @param {string} [mime='text/plain;charset=utf-8']
 * @returns {boolean} true when the download was triggered
 */
export function downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  return downloadBlob(filename, new Blob([String(text)], { type: mime }));
}

/**
 * Convert a canvas `data:` URL to a Blob without external dependencies.
 * @param {string} dataURL
 * @returns {Blob}
 */
function dataURLToBlob(dataURL) {
  const [meta, data] = String(dataURL).split(',');
  const mime = /^data:([^;,]+)/.exec(meta || '')?.[1] || 'image/png';
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Export `<canvas>` content as a PNG download.
 * @param {HTMLCanvasElement} canvas
 * @param {string} [filename='conway-8bit.png']
 * @returns {void}
 */
export function downloadCanvasPNG(canvas, filename = 'conway-8bit.png') {
  if (!canvas) return;

  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(filename, blob);
    }, 'image/png');
    return;
  }

  // Fallback for environments without toBlob (e.g. some older browsers).
  if (typeof canvas.toDataURL === 'function') {
    downloadBlob(filename, dataURLToBlob(canvas.toDataURL('image/png')));
  }
}

// ---------------------------------------------------------------------------
// Drag & drop
// ---------------------------------------------------------------------------

/**
 * Read a dropped pattern file (`.rle`, `.cells`, `.lif`, `.txt`) as text.
 * Rejects when the file cannot be read or its extension is not supported.
 * @param {File} file
 * @returns {Promise<{ name: string, text: string }>}
 */
export function readDroppedFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No file provided'));
      return;
    }

    const name = String(file.name || '');
    const lower = name.toLowerCase();
    if (!PATTERN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      reject(new Error(`Unsupported file type "${name}". Use .rle, .cells, .lif or .txt.`));
      return;
    }

    if (typeof file.text === 'function') {
      file.text().then(
        (text) => resolve({ name, text }),
        (err) => reject(err ?? new Error(`Could not read "${name}"`))
      );
      return;
    }

    // Fallback for browsers without File.prototype.text().
    if (typeof FileReader === 'undefined') {
      reject(new Error(`Could not read "${name}"`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ name, text: String(reader.result ?? '') });
    reader.onerror = () => reject(new Error(`Could not read "${name}"`));
    reader.readAsText(file);
  });
}

// ---------------------------------------------------------------------------
// localStorage bookmarks
// ---------------------------------------------------------------------------

/** @param {number} slot @returns {string} */
function bookmarkKey(slot) {
  return `${BOOKMARK_PREFIX}${slot}`;
}

/**
 * Save a bookmark in slot `slot`: the rule, the generation and the live
 * cells as `[[x, y], ...]`.
 *
 * @param {number} slot
 * @param {object} engine any object with `rule`, `generation` and `liveCells()`
 * @returns {boolean} false when localStorage is unavailable or saving fails
 */
export function saveBookmark(slot, engine) {
  const storage = safeLocalStorage();
  if (!storage) return false;

  try {
    const data = {
      rule: engine && engine.rule ? String(engine.rule) : 'B3/S23',
      generation: engine ? Number(engine.generation) || 0 : 0,
      cells: engine ? Array.from(engine.liveCells()) : [],
      savedAt: Date.now(),
    };
    storage.setItem(bookmarkKey(slot), JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

/**
 * Load and parse the bookmark stored in slot `slot`.
 * @param {number} slot
 * @returns {object | null} the parsed bookmark, or null when absent/corrupt
 */
export function loadBookmark(slot) {
  const storage = safeLocalStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(bookmarkKey(slot));
    if (raw === null) return null;
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * List bookmarks for the given slots as `{ slot, data }` pairs, where `data`
 * is the parsed bookmark or null for empty/unreadable slots.
 * @param {number[]} [slots=[1, 2, 3]]
 * @returns {Array<{ slot: number, data: object | null }>}
 */
export function listBookmarks(slots = [1, 2, 3]) {
  return slots.map((slot) => ({ slot, data: loadBookmark(slot) }));
}

/**
 * Delete the bookmark stored in slot `slot`.
 * @param {number} slot
 * @returns {boolean} true when the slot was removed (or was already empty)
 */
export function deleteBookmark(slot) {
  const storage = safeLocalStorage();
  if (!storage) return false;

  try {
    storage.removeItem(bookmarkKey(slot));
    return true;
  } catch {
    return false;
  }
}
