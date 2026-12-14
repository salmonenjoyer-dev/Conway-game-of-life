/**
 * CONWAY'S GAME OF LIFE — 8-BIT EDITION
 * main.js — wires the sparse infinite engine, the camera renderer, audio and
 * the one-screen arcade UI together.
 *
 *   engine.js     GameOfLifeEngine (sparse unbounded universe, rules, undo)
 *   renderer.js   PixelRenderer (full-container canvas, camera, zoom-to-cursor)
 *   stats.js      LifeStats (status / peak / delta / bbox + population graph)
 *   selection.js  SelectionManager (marquee select + clipboard / transforms)
 *   io.js         downloads, drag-and-drop and localStorage bookmarks
 *   rle.js        RLE / plaintext parse + export, rotate / flip helpers
 */

import { GameOfLifeEngine } from './engine.js?v=20261214225724';
import { PATTERNS } from './patterns.js?v=20261214225724';
import { PixelRenderer } from './renderer.js?v=20261214225724';
import { RetroAudio } from './audio.js?v=20261214225724';
import { parsePatternText, exportRLE, exportPlaintext, rotateCellsCW, flipCellsH } from './rle.js?v=20261214225724';
import { LifeStats } from './stats.js?v=20261214225724';
import { SelectionManager } from './selection.js?v=20261214225724';
import {
  downloadTextFile,
  downloadCanvasPNG,
  saveBookmark,
  loadBookmark,
  listBookmarks,
  readDroppedFile,
} from './io.js?v=20261214225724';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BASE_CELL = 14; // "100%" zoom, in CSS px per cell
const DEFAULT_FPS = 12;
const PAN_PX = 64; // keyboard pan step, in CSS pixels
const BUTTON_ZOOM = 1.25;
const MAX_RANDOM_W = 200;
const MAX_RANDOM_H = 150;
const MAX_FIT_CELL = 24;

// Rule presets (LifeViewer classics) in dropdown order.
const RULES = [
  { rule: 'B3/S23', label: 'CONWAY' },
  { rule: 'B36/S23', label: 'HIGHLIFE' },
  { rule: 'B3678/S34678', label: 'DAY & NIGHT' },
  { rule: 'B2/S', label: 'SEEDS' },
  { rule: 'B3/S012345678', label: 'LIFE W/O DEATH' },
  { rule: 'B1357/S1357', label: 'REPLICATOR' },
  { rule: 'B35678/S5678', label: 'DIAMOEBA' },
];
const DEFAULT_RULE = 'B3/S23';

const TOOL_HINTS = {
  draw: 'DRAW: CLICK OR DRAG · R-DRAG ERASES · SHIFT-DRAG PANS',
  erase: 'ERASE: DRAG OVER CELLS · SHIFT-DRAG PANS',
  pan: 'PAN: DRAG TO MOVE · WHEEL ZOOMS',
  select: 'SELECT: DRAG A REGION · CTRL+C / X / V',
  stamp: 'CLICK TO PLACE · Q ROTATE · E FLIP',
};
const TOOL_KEYS = ['draw', 'erase', 'pan', 'select', 'stamp'];

const engine = new GameOfLifeEngine();
const audio = new RetroAudio();
const stats = new LifeStats({ maxSamples: 120, maxHashWindow: 64 });
const selection = new SelectionManager();

const canvas = document.getElementById('board');
const renderer = new PixelRenderer(canvas, {
  cellSize: BASE_CELL,
  inverted: false,
  showGrid: true,
  scanlines: true,
  showDeaths: true,
});

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

const app = $('app');
const boardWrap = $('board-wrap');
const boardHint = $('board-hint');
const playBtn = $('btn-play');
const stepBtn = $('btn-step');
const undoBtn = $('btn-undo');
const clearBtn = $('btn-clear');
const randomBtn = $('btn-random');
const resetBtn = $('btn-reset');
const stepSizeSelect = $('step-size');
const speedSlider = $('speed');
const speedOut = $('speed-out');
const ruleSelect = $('rule-select');
const ruleCustom = $('rule-custom');
const ruleInput = $('rule-input');
const ruleApplyBtn = $('btn-rule-apply');
const ruleOut = $('rule-out');
const fitBtn = $('btn-fit');
const patternSelect = $('pattern-select');
const patternSearch = $('pattern-search');
const rotateBtn = $('btn-rotate');
const flipBtn = $('btn-flip');
const rleBtn = $('btn-rle');
const toggleGrid = $('toggle-grid');
const toggleDeaths = $('toggle-deaths');
const toggleScan = $('toggle-scan');
const themeButtons = [...document.querySelectorAll('.theme-switch [data-theme]')];
const toggleMute = $('toggle-mute');
const hudGen = $('hud-gen');
const hudPop = $('hud-pop');
const hudStatus = $('hud-status');
const zoomInBtn = $('btn-zoom-in');
const zoomOutBtn = $('btn-zoom-out');
const zoomValue = $('zoom-value');
const rleModal = $('rle-modal');
const rleText = $('rle-text');
const rleStatus = $('rle-status');
const helpModal = $('help-modal');
const helpBtn = $('btn-help');
const helpCloseBtn = $('btn-help-close');
const drawerBtn = $('btn-drawer');
const drawerBackdrop = $('drawer-backdrop');
const selPanel = $('sel-panel');
const selInfo = $('sel-info');
const selCopyBtn = $('btn-sel-copy');
const selCutBtn = $('btn-sel-cut');
const selPasteBtn = $('btn-sel-paste');
const selDelBtn = $('btn-sel-del');
const selInvertBtn = $('btn-sel-invert');
const selRandBtn = $('btn-sel-rand');
const selRotBtn = $('btn-sel-rot');
const selFlipBtn = $('btn-sel-flip');
/** Action buttons that require an existing selection region. */
const selRegionButtons = [selCopyBtn, selCutBtn, selDelBtn, selInvertBtn, selRandBtn, selRotBtn, selFlipBtn];
const statStatus = $('stat-status');
const statPeak = $('stat-peak');
const statDelta = $('stat-delta');
const statBbox = $('stat-bbox');
const statsGraphCanvas = $('stats-graph');
const fileDlRleBtn = $('btn-dl-rle');
const fileSavePngBtn = $('btn-save-png');
const fileStatus = $('file-status');
const toolButtons = Array.from(document.querySelectorAll('.tool[data-tool]'));

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

function findPattern(id) {
  return PATTERNS.find((pattern) => pattern.id === id) || null;
}

const categories = new Map();
for (const pattern of PATTERNS) {
  if (!categories.has(pattern.category)) categories.set(pattern.category, []);
  categories.get(pattern.category).push(pattern);
}

function patternMatches(pattern, query) {
  if (!query) return true;
  return (
    pattern.name.toLowerCase().includes(query) ||
    pattern.category.toLowerCase().includes(query) ||
    String(pattern.description || '').toLowerCase().includes(query)
  );
}

let selectedPattern = findPattern('gosper-glider-gun');

/** Rebuild the pattern <select>, optionally filtered by a search query. */
function renderPatternSelect(query = '') {
  const q = String(query || '').trim().toLowerCase();
  const previous = patternSelect.value;
  patternSelect.textContent = '';
  for (const [category, patterns] of categories) {
    const visible = q ? patterns.filter((pattern) => patternMatches(pattern, q)) : patterns;
    if (visible.length === 0) continue;
    const group = document.createElement('optgroup');
    group.label = category;
    for (const pattern of visible) {
      const option = document.createElement('option');
      option.value = pattern.id;
      option.textContent = `${pattern.name}  (${pattern.cells.length})`;
      group.appendChild(option);
    }
    patternSelect.appendChild(group);
  }
  const ids = Array.from(patternSelect.options, (option) => option.value);
  patternSelect.value = ids.includes(previous) ? previous : ids[0] ?? '';
  selectedPattern = findPattern(patternSelect.value);
  refreshStamp();
  ghost = null;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let running = true; // boots straight into the action
let fps = DEFAULT_FPS;
let tool = 'draw';
let ghost = null;
let stampPattern = null; // the armed stamp (selected pattern + transforms)
let pointerCell = null; // last world cell under the cursor (ghost anchor)
let stepSize = 1;
let currentRule = DEFAULT_RULE;
let spaceHeld = false;
let spaceDragged = false;

let accumulator = 0;
let lastFrameTime = performance.now();
let lastHudTime = 0;

// Fill the rule <select>: presets first, custom last.
for (const { rule, label } of RULES) {
  const option = document.createElement('option');
  option.value = rule;
  option.textContent = `${label}  (${rule})`;
  ruleSelect.appendChild(option);
}
const customOption = document.createElement('option');
customOption.value = 'custom';
customOption.textContent = 'CUSTOM…';
ruleSelect.appendChild(customOption);
ruleSelect.value = DEFAULT_RULE;

renderPatternSelect();
patternSelect.value = 'gosper-glider-gun';
selectedPattern = findPattern('gosper-glider-gun');
refreshStamp();

patternSearch.addEventListener('input', () => renderPatternSelect(patternSearch.value));
patternSelect.addEventListener('change', () => {
  selectedPattern = findPattern(patternSelect.value);
  refreshStamp();
  ghost = null;
  setTool('stamp');
  patternSelect.blur();
});

// ---------------------------------------------------------------------------
// Startup scene: a Gosper Glider Gun firing towards a Pulsar. Placed near the
// origin, then the camera fits it.
// ---------------------------------------------------------------------------

function seedUniverse() {
  const gun = findPattern('gosper-glider-gun');
  const pulsar = findPattern('pulsar');
  if (gun) engine.loadPattern(gun.cells, -18, -8);
  if (pulsar) engine.loadPattern(pulsar.cells, 14, 18);
}
seedUniverse();
stats.reset(engine);

// ---------------------------------------------------------------------------
// Main loop: fixed-rate stepping (driven by the FPS slider) + per-frame draw.
// ---------------------------------------------------------------------------

function loop(now) {
  if (running) {
    const interval = 1000 / fps;
    accumulator += now - lastFrameTime;
    accumulator = Math.min(accumulator, interval * 8); // no catch-up bursts
    let stepped = false;
    while (accumulator >= interval) {
      engine.step();
      stats.record(engine);
      accumulator -= interval;
      stepped = true;
    }
    if (stepped) audio.playStep(engine.population);
  } else {
    accumulator = 0;
  }
  lastFrameTime = now;

  // How far the clock is toward the next step: lets the death glow fade smoothly.
  const phase = running ? Math.min(0.999, accumulator / (1000 / fps)) : 0;
  renderer.render(engine, tool === 'stamp' ? ghost : null, selection.rect, phase);
  if (now - lastHudTime > 90) {
    lastHudTime = now;
    updateHud();
  }
  requestAnimationFrame(loop);
}

function updateHud() {
  hudGen.textContent = String(engine.generation).padStart(4, '0');
  hudPop.textContent = String(engine.population).padStart(4, '0');
  hudStatus.textContent = running ? 'RUN' : 'PAUSED';
  hudStatus.classList.toggle('running', running);
  playBtn.textContent = running ? 'PAUSE' : 'PLAY';
  undoBtn.disabled = !engine.canUndo;

  const summary = stats.getSummary(engine);
  statStatus.textContent = summary.status;
  statPeak.textContent = String(summary.peakPopulation).padStart(4, '0');
  statDelta.textContent = `+${summary.births} / -${summary.deaths}`;
  statBbox.textContent = summary.bbox ? `${summary.bbox.width}×${summary.bbox.height}` : '-';
  stats.renderGraph(statsGraphCanvas, { inverted: renderer.inverted });

  zoomValue.textContent = `${Math.round((renderer.cellSize / BASE_CELL) * 100)}%`;
  zoomOutBtn.disabled = renderer.cellSize <= 1;
  zoomInBtn.disabled = renderer.cellSize >= 64;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function setRunning(next) {
  if (running === next) return;
  running = next;
  accumulator = 0;
  lastFrameTime = performance.now();
  updateHud();
}

function toggleRunning() {
  setRunning(!running);
}

function superstep() {
  const steps = stepSize;
  const startGen = engine.generation;
  engine.step(steps);
  for (let i = 0; engine.generation - startGen < steps && i < steps; i++) {
    engine.step();
  }
  stats.record(engine);
  audio.playStep(engine.population);
  updateHud();
}

function doUndo() {
  if (!engine.canUndo) return;
  engine.undo();
  stats.reset(engine);
  audio.playToggle(false);
  updateHud();
}

function doReset() {
  engine.reset();
  accumulator = 0;
  stats.reset(engine);
  clearSelection();
  audio.playClear();
  updateHud();
}

function doClear() {
  engine.clear();
  stats.reset(engine);
  clearSelection();
  audio.playClear();
  updateHud();
}

/** Fill the visible area (at most 200x150 cells around the view centre). */
function doRandomize() {
  const vis = renderer.getVisibleRect();
  const cx = (vis.minX + vis.maxX) / 2;
  const cy = (vis.minY + vis.maxY) / 2;
  const halfW = Math.min((vis.maxX - vis.minX) / 2, MAX_RANDOM_W / 2);
  const halfH = Math.min((vis.maxY - vis.minY) / 2, MAX_RANDOM_H / 2);
  engine.randomize(0.28, {
    minX: Math.ceil(cx - halfW),
    maxX: Math.floor(cx + halfW) - 1,
    minY: Math.ceil(cy - halfH),
    maxY: Math.floor(cy + halfH) - 1,
  });
  stats.reset(engine);
  clearSelection();
  audio.playStamp();
  updateHud();
}

function setFps(next) {
  fps = Math.min(30, Math.max(1, Math.floor(next) || DEFAULT_FPS));
  speedSlider.value = String(fps);
  speedOut.textContent = String(fps);
}

function adjustSpeed(delta) {
  setFps(fps + delta);
}

/** Switch the active tool and sync every piece of UI that depends on it. */
function setTool(next) {
  if (!TOOL_KEYS.includes(next)) return;
  if (tool === 'select' && next !== 'select') clearSelection();
  tool = next;
  ghost = null;
  for (const button of toolButtons) {
    button.setAttribute('aria-checked', button.dataset.tool === tool ? 'true' : 'false');
  }
  boardHint.textContent = TOOL_HINTS[tool];
  selPanel.hidden = tool !== 'select';
  canvas.classList.toggle('pan-cursor', tool === 'pan');
  if (tool === 'stamp' && pointerCell && stampPattern) {
    ghost = makeGhost(stampPattern, pointerCell.x, pointerCell.y);
  }
}

for (const button of toolButtons) {
  button.addEventListener('click', () => {
    setTool(button.dataset.tool);
    button.blur();
  });
}

playBtn.addEventListener('click', toggleRunning);
stepBtn.addEventListener('click', superstep);
undoBtn.addEventListener('click', doUndo);
clearBtn.addEventListener('click', doClear);
randomBtn.addEventListener('click', doRandomize);
resetBtn.addEventListener('click', doReset);
rotateBtn.addEventListener('click', rotateStamp);
flipBtn.addEventListener('click', flipStamp);
rleBtn.addEventListener('click', openRleModal);
selCopyBtn.addEventListener('click', copySelection);
selCutBtn.addEventListener('click', cutSelection);
selPasteBtn.addEventListener('click', pasteSelection);
selDelBtn.addEventListener('click', deleteSelectionCells);
selInvertBtn.addEventListener('click', invertSelectionCells);
selRandBtn.addEventListener('click', randomizeSelectionCells);
selRotBtn.addEventListener('click', rotateSelectionCells);
selFlipBtn.addEventListener('click', flipSelectionCells);

stepSizeSelect.addEventListener('change', () => {
  stepSize = Math.min(1000, Math.max(1, Number(stepSizeSelect.value) || 1));
  stepSizeSelect.blur();
});

speedSlider.addEventListener('input', () => {
  setFps(Number(speedSlider.value) || DEFAULT_FPS);
});

toggleGrid.addEventListener('change', () => {
  renderer.setOptions({ showGrid: toggleGrid.checked });
});
toggleDeaths.addEventListener('change', () => {
  renderer.setOptions({ showDeaths: toggleDeaths.checked });
});
toggleScan.addEventListener('change', () => {
  renderer.setOptions({ scanlines: toggleScan.checked });
});
// Dark / light mode. The <head> script already set html.light before paint;
// here we sync the board renderer and button, and remember the choice.
function applyTheme(theme, save = false) {
  const light = theme === 'light';
  document.documentElement.classList.toggle('light', light);
  renderer.setOptions({ inverted: light });
  for (const btn of themeButtons) {
    btn.setAttribute('aria-checked', String(btn.dataset.theme === theme));
  }
  if (save) {
    try {
      localStorage.setItem('life-theme', theme);
    } catch {
      /* storage unavailable: theme just won't persist */
    }
  }
  updateHud(); // repaint the stats graph in the new colours
}
function toggleTheme() {
  applyTheme(document.documentElement.classList.contains('light') ? 'dark' : 'light', true);
}
for (const btn of themeButtons) {
  btn.addEventListener('click', () => applyTheme(btn.dataset.theme, true));
}
toggleMute.addEventListener('change', () => {
  audio.muted = !toggleMute.checked;
});

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const RULE_RE = /^B\d*\/S\d*$/;

function isValidRule(text) {
  return RULE_RE.test(String(text || '').trim().toUpperCase());
}

function applyRule(ruleText) {
  const rule = String(ruleText || '').trim().toUpperCase();
  if (!isValidRule(rule)) return false;
  if (!engine.setRule(rule)) {
    ruleOut.textContent = 'INVALID';
    return false;
  }
  currentRule = engine.rule;
  ruleOut.textContent = currentRule;
  ruleSelect.value = RULES.some((preset) => preset.rule === rule) ? rule : 'custom';
  ruleCustom.hidden = ruleSelect.value !== 'custom';
  return true;
}

function applyCustomRule() {
  const raw = ruleInput.value.trim();
  if (!isValidRule(raw)) {
    ruleInput.classList.add('invalid');
    ruleOut.textContent = 'INVALID';
    audio.playToggle(false);
    return;
  }
  ruleInput.classList.remove('invalid');
  ruleInput.value = raw.toUpperCase();
  applyRule(raw);
  audio.playToggle(true);
}

ruleSelect.addEventListener('change', () => {
  const value = ruleSelect.value;
  if (value === 'custom') {
    ruleCustom.hidden = false;
    ruleInput.value = currentRule;
    ruleInput.focus();
    return;
  }
  ruleCustom.hidden = true;
  if (applyRule(value)) audio.playToggle(true);
  ruleSelect.blur();
});

ruleApplyBtn.addEventListener('click', applyCustomRule);

ruleInput.addEventListener('input', () => {
  ruleInput.classList.remove('invalid');
  if (ruleOut.textContent === 'INVALID') ruleOut.textContent = currentRule;
});

// ---------------------------------------------------------------------------
// Camera: zoom, pan, fit
// ---------------------------------------------------------------------------

function zoomAtCentre(factor) {
  renderer.zoomAt(factor, renderer.width / 2, renderer.height / 2);
  updateHud();
}

function zoomIn() {
  zoomAtCentre(BUTTON_ZOOM);
}

function zoomOut() {
  zoomAtCentre(1 / BUTTON_ZOOM);
}

zoomInBtn.addEventListener('click', zoomIn);
zoomOutBtn.addEventListener('click', zoomOut);

// Wheel over the board zooms towards the cursor; the page never scrolls.
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    if (event.deltaY === 0) return;
    const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
    const dy = Math.max(-300, Math.min(300, event.deltaY * unit));
    const rect = canvas.getBoundingClientRect();
    renderer.zoomAt(Math.pow(1.0017, -dy), event.clientX - rect.left, event.clientY - rect.top);
    updateHud();
  },
  { passive: false },
);

function panView(dx, dy) {
  renderer.panBy(dx, dy);
}

/** Fit View (F): frame the live cells, or recentre on the origin if empty. */
function fitView() {
  const bbox = engine.getBoundingBox();
  if (bbox) {
    renderer.fitToBounds(bbox);
    if (renderer.cellSize > MAX_FIT_CELL) renderer.setCellSize(MAX_FIT_CELL);
  } else {
    renderer.resetView(BASE_CELL);
  }
  updateHud();
}

fitBtn.addEventListener('click', () => {
  fitView();
  audio.playToggle(true);
});

// ---------------------------------------------------------------------------
// Drawer (narrow screens) and help overlay
// ---------------------------------------------------------------------------

function setDrawer(open) {
  app.classList.toggle('drawer-open', open);
  drawerBackdrop.hidden = !open;
  drawerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

drawerBtn.addEventListener('click', () => setDrawer(!app.classList.contains('drawer-open')));
drawerBackdrop.addEventListener('click', () => setDrawer(false));

let helpOpen = false;

function openHelp() {
  helpOpen = true;
  helpModal.hidden = false;
  helpCloseBtn.focus();
}

function closeHelp() {
  helpOpen = false;
  helpModal.hidden = true;
  helpBtn.focus();
}

helpBtn.addEventListener('click', () => (helpOpen ? closeHelp() : openHelp()));
helpCloseBtn.addEventListener('click', closeHelp);
helpModal.addEventListener('click', (event) => {
  if (event.target === helpModal) closeHelp();
});

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------

function isTextEntry(element) {
  if (!element) return false;
  const tag = element.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (element.type || 'text').toLowerCase();
    return type !== 'range' && type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return false;
}

document.addEventListener('keydown', (event) => {
  const target = event.target;

  if ((event.ctrlKey || event.metaKey) && !event.altKey && !rleModalOpen && !helpOpen && !isTextEntry(target)) {
    switch (event.key.toLowerCase()) {
      case 'c':
        event.preventDefault();
        copySelection();
        return;
      case 'x':
        event.preventDefault();
        cutSelection();
        return;
      case 'v':
        event.preventDefault();
        pasteSelection();
        return;
    }
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  // Modals swallow every shortcut except ESC.
  if (rleModalOpen || helpOpen) {
    if (event.code === 'Escape') {
      event.preventDefault();
      if (helpOpen) closeHelp();
      else closeRleModal();
    }
    return;
  }

  if (event.code === 'Enter' && target === ruleInput) {
    event.preventDefault();
    applyCustomRule();
    return;
  }

  if (event.code === 'KeyT' && !event.ctrlKey && !event.metaKey && !event.altKey && !isTextEntry(target)) {
    event.preventDefault();
    toggleTheme();
    return;
  }

  if (event.key === '?' && !isTextEntry(target)) {
    event.preventDefault();
    openHelp();
    return;
  }

  // Space: tap toggles play, hold + drag pans (resolved on keyup).
  if (event.code === 'Space') {
    if (target instanceof HTMLButtonElement) return; // native click fires on keyup
    if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) return;
    if (isTextEntry(target)) return;
    event.preventDefault();
    if (!event.repeat) {
      spaceHeld = true;
      spaceDragged = false;
      canvas.classList.add('pan-cursor');
    }
    return;
  }

  if (event.code === 'Enter') {
    if (target instanceof HTMLButtonElement) return;
    if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) return;
    if (isTextEntry(target)) return;
    event.preventDefault();
    if (!event.repeat) toggleRunning();
    return;
  }

  if (event.code === 'Tab') {
    if (!isTextEntry(target)) {
      event.preventDefault();
      superstep();
    }
    return;
  }

  if (isTextEntry(target)) return;

  switch (event.code) {
    case 'Digit1':
    case 'Numpad1':
    case 'Digit2':
    case 'Numpad2':
    case 'Digit3':
    case 'Numpad3':
    case 'Digit4':
    case 'Numpad4':
    case 'Digit5':
    case 'Numpad5':
      setTool(TOOL_KEYS[Number(event.code.slice(-1)) - 1]);
      break;
    case 'Equal':
    case 'NumpadAdd':
      zoomIn();
      break;
    case 'Minus':
    case 'NumpadSubtract':
      zoomOut();
      break;
    case 'BracketLeft':
      adjustSpeed(-1);
      break;
    case 'BracketRight':
      adjustSpeed(1);
      break;
    case 'KeyS':
      superstep();
      break;
    case 'KeyZ':
    case 'Backspace':
      event.preventDefault();
      doUndo();
      break;
    case 'KeyC':
      doClear();
      break;
    case 'KeyR':
      doRandomize();
      break;
    case 'KeyF':
      fitView();
      break;
    case 'KeyV':
      setTool(tool === 'select' ? 'draw' : 'select');
      break;
    case 'Delete':
      event.preventDefault();
      deleteSelectionCells();
      break;
    case 'KeyQ':
      rotateStamp();
      break;
    case 'KeyE':
      flipStamp();
      break;
    case 'ArrowLeft':
    case 'KeyH':
      event.preventDefault();
      panView(-PAN_PX, 0);
      break;
    case 'ArrowRight':
    case 'KeyL':
      event.preventDefault();
      panView(PAN_PX, 0);
      break;
    case 'ArrowUp':
    case 'KeyK':
      event.preventDefault();
      panView(0, -PAN_PX);
      break;
    case 'ArrowDown':
    case 'KeyJ':
      event.preventDefault();
      panView(0, PAN_PX);
      break;
    case 'Escape':
      if (app.classList.contains('drawer-open')) {
        setDrawer(false);
      } else if (selectionDragging) {
        selectionDragging = false;
        selection.clear();
        updateSelectionButtons();
      } else if (tool !== 'draw') {
        setTool('draw');
      } else if (selection.hasSelection) {
        clearSelection();
      }
      break;
  }
});

document.addEventListener('keyup', (event) => {
  if (event.code !== 'Space' || !spaceHeld) return;
  spaceHeld = false;
  canvas.classList.toggle('pan-cursor', tool === 'pan');
  if (!spaceDragged && !rleModalOpen && !helpOpen) toggleRunning();
});

window.addEventListener('blur', () => {
  spaceHeld = false;
  canvas.classList.toggle('pan-cursor', tool === 'pan');
});

// ---------------------------------------------------------------------------
// Stamp transforms: rotate 90° CW / flip horizontally
// ---------------------------------------------------------------------------

function copyCells(cells) {
  return cells.map(([x, y]) => [x, y]);
}

function refreshStamp() {
  stampPattern = selectedPattern
    ? { name: selectedPattern.name, cells: copyCells(selectedPattern.cells) }
    : null;
}

function rotateStamp() {
  if (!stampPattern) return;
  stampPattern.cells = rotateCellsCW(copyCells(stampPattern.cells));
  audio.playToggle(true);
  refreshGhost();
}

function flipStamp() {
  if (!stampPattern) return;
  stampPattern.cells = flipCellsH(copyCells(stampPattern.cells));
  audio.playToggle(true);
  refreshGhost();
}

function refreshGhost() {
  if (tool === 'stamp' && pointerCell && stampPattern) {
    ghost = makeGhost(stampPattern, pointerCell.x, pointerCell.y);
  }
}

// ---------------------------------------------------------------------------
// Painting, stamping, panning and selecting on the canvas
// ---------------------------------------------------------------------------

let painting = false;
let panDragging = false;
let selectionDragging = false;
let lastPanPos = { x: 0, y: 0 };
let strokeValue = 1;
let dragMoved = false;
let changedOnDown = false;
let strokeChanged = false;
let startCell = { x: 0, y: 0 };
let lastCell = { x: 0, y: 0 };
let lastPaintBeep = 0;

/** Active touch pointers, for two-finger pinch zoom + pan. */
const touches = new Map();
let pinch = null;

/** Paint one cell; beep (throttled) only when it actually changes. */
function paintCell(cell, value) {
  if (engine.getCell(cell.x, cell.y) === value) return false;
  engine.setCell(cell.x, cell.y, value);
  strokeChanged = true;
  const now = performance.now();
  if (now - lastPaintBeep > 45) {
    audio.playToggle(value === 1);
    lastPaintBeep = now;
  }
  return true;
}

/** Paint every cell on the line between two cells (fast drags leave no gaps). */
function paintLine(from, to, value) {
  let x = from.x;
  let y = from.y;
  const dx = Math.abs(to.x - x);
  const dy = Math.abs(to.y - y);
  const sx = x < to.x ? 1 : -1;
  const sy = y < to.y ? 1 : -1;
  let err = dx - dy;
  for (let guard = 0; guard < 5000; guard++) {
    paintCell({ x, y }, value);
    if (x === to.x && y === to.y) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Ghost preview centred on a cell: { cells, x, y } for the renderer. */
function makeGhost(pattern, cellX, cellY) {
  if (!pattern || pattern.cells.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [dx, dy] of pattern.cells) {
    if (dx < minX) minX = dx;
    if (dx > maxX) maxX = dx;
    if (dy < minY) minY = dy;
    if (dy > maxY) maxY = dy;
  }
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  return {
    cells: pattern.cells,
    x: cellX - minX - Math.floor(width / 2),
    y: cellY - minY - Math.floor(height / 2),
  };
}

function stampPatternAt(event) {
  if (!stampPattern) return;
  const cell = renderer.getCellFromEvent(event);
  const target = makeGhost(stampPattern, cell.x, cell.y);
  if (!target) return;
  engine.loadPattern(stampPattern.cells, target.x, target.y);
  stats.reset(engine);
  audio.playStamp();
}

function capture(event) {
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    /* pointer capture is a nicety, not a requirement */
  }
}

function release(event) {
  try {
    canvas.releasePointerCapture(event.pointerId);
  } catch {
    /* ignore */
  }
}

function startPanDrag(event) {
  event.preventDefault();
  capture(event);
  panDragging = true;
  painting = false;
  ghost = null;
  pointerCell = null;
  lastPanPos = { x: event.clientX, y: event.clientY };
  canvas.classList.add('pan-dragging');
}

function movePanDrag(event) {
  if (!panDragging) return;
  const dx = event.clientX - lastPanPos.x;
  const dy = event.clientY - lastPanPos.y;
  lastPanPos = { x: event.clientX, y: event.clientY };
  // Content follows the cursor, so the view moves opposite to the pointer.
  panView(-dx, -dy);
}

function endPanDrag(event) {
  if (!panDragging) return;
  panDragging = false;
  canvas.classList.remove('pan-dragging');
  release(event);
}

function startSelectDrag(event) {
  event.preventDefault();
  capture(event);
  const cell = renderer.getCellFromEvent(event);
  selection.start(cell.x, cell.y);
  selectionDragging = true;
  updateSelectionButtons();
}

function endSelectDrag(event) {
  if (!selectionDragging) return;
  selectionDragging = false;
  selection.finish();
  release(event);
  updateSelectionButtons();
}

function pinchState() {
  const [a, b] = Array.from(touches.values());
  return {
    dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
  };
}

function cancelGestures() {
  painting = false;
  panDragging = false;
  canvas.classList.remove('pan-dragging');
  if (selectionDragging) {
    selectionDragging = false;
    selection.finish();
    updateSelectionButtons();
  }
}

canvas.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'touch') {
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size === 2) {
      cancelGestures();
      pinch = pinchState();
      capture(event);
      return;
    }
    if (touches.size > 2) return;
  }

  const wantsPan =
    event.button === 1 ||
    (event.button === 0 && (tool === 'pan' || event.shiftKey || spaceHeld));
  if (wantsPan) {
    if (spaceHeld) spaceDragged = true;
    startPanDrag(event);
    return;
  }
  if (tool === 'select' && event.button === 0) {
    startSelectDrag(event);
    return;
  }
  if (tool === 'stamp') {
    if (event.button === 0) stampPatternAt(event);
    else if (event.button === 2) setTool('draw');
    return;
  }
  event.preventDefault();
  capture(event);
  painting = true;
  dragMoved = false;
  strokeChanged = false;
  const erasing = tool === 'erase' || event.button === 2;
  strokeValue = erasing ? 0 : 1;
  startCell = renderer.getCellFromEvent(event);
  lastCell = startCell;
  changedOnDown = paintCell(startCell, strokeValue);
});

canvas.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && touches.size === 2) {
      const next = pinchState();
      const rect = canvas.getBoundingClientRect();
      renderer.zoomAt(next.dist / pinch.dist, next.mx - rect.left, next.my - rect.top);
      renderer.panBy(-(next.mx - pinch.mx), -(next.my - pinch.my));
      pinch = next;
      return;
    }
  }
  if (panDragging) {
    movePanDrag(event);
    return;
  }
  if (selectionDragging) {
    const cell = renderer.getCellFromEvent(event);
    selection.update(cell.x, cell.y);
    updateSelInfo();
    return;
  }
  if (tool === 'stamp') {
    pointerCell = renderer.getCellFromEvent(event);
    ghost = makeGhost(stampPattern, pointerCell.x, pointerCell.y);
    return;
  }
  if (!painting) return;
  const cell = renderer.getCellFromEvent(event);
  if (cell.x === lastCell.x && cell.y === lastCell.y) return;
  dragMoved = true;
  paintLine(lastCell, cell, strokeValue);
  lastCell = cell;
});

function endStroke(event) {
  if (!painting) return;
  painting = false;
  release(event);
  // A plain left click in DRAW whose press changed nothing toggles the cell.
  if (!dragMoved && event.button === 0 && tool === 'draw' && !changedOnDown) {
    const next = engine.toggleCell(startCell.x, startCell.y);
    audio.playToggle(next === 1);
    strokeChanged = true;
  }
  if (strokeChanged) {
    stats.reset(engine);
    updateHud();
  }
}

canvas.addEventListener('pointerup', (event) => {
  if (event.pointerType === 'touch') {
    touches.delete(event.pointerId);
    if (pinch) {
      if (touches.size < 2) pinch = null;
      release(event);
      return;
    }
  }
  if (panDragging) endPanDrag(event);
  else if (selectionDragging) endSelectDrag(event);
  else endStroke(event);
});

canvas.addEventListener('pointercancel', (event) => {
  touches.delete(event.pointerId);
  if (touches.size < 2) pinch = null;
  cancelGestures();
});

canvas.addEventListener('pointerleave', () => {
  ghost = null;
  pointerCell = null;
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

// ---------------------------------------------------------------------------
// Selection clipboard & transforms
// ---------------------------------------------------------------------------

function updateSelInfo() {
  const rect = selection.rect;
  selInfo.textContent = rect ? `${rect.w}×${rect.h}` : 'DRAG TO SELECT';
}

function updateSelectionButtons() {
  const has = selection.hasSelection;
  for (const button of selRegionButtons) button.disabled = !has;
  const hasClipboard = Array.isArray(selection.clipboard) && selection.clipboard.length > 0;
  selPasteBtn.disabled = !hasClipboard;
  updateSelInfo();
}

function afterRegionMutation() {
  stats.reset(engine);
  updateSelectionButtons();
  updateHud();
}

function copySelection() {
  if (!selection.hasSelection) return;
  const cells = selection.copy(engine);
  const any = Array.isArray(cells) && cells.length > 0;
  updateSelectionButtons();
  audio.playToggle(any);
}

function cutSelection() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.cut(engine);
  afterRegionMutation();
  audio.playClear();
}

function pasteSelection() {
  const cells = selection.clipboard;
  if (!Array.isArray(cells) || cells.length === 0) return;
  stampPattern = { name: 'CLIPBOARD', cells };
  setTool('stamp'); // paste arms the clipboard in the STAMP tool
  audio.playToggle(true);
}

function deleteSelectionCells() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.deleteSelection(engine);
  afterRegionMutation();
  audio.playClear();
}

function invertSelectionCells() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.invertSelection(engine);
  afterRegionMutation();
  audio.playToggle(true);
}

function randomizeSelectionCells() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.randomizeSelection(engine);
  afterRegionMutation();
  audio.playStamp();
}

function rotateSelectionCells() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.rotateSelectionCW(engine);
  afterRegionMutation();
  audio.playToggle(true);
}

function flipSelectionCells() {
  if (!selection.hasSelection) return;
  engine.pushUndo();
  selection.flipSelectionH(engine);
  afterRegionMutation();
  audio.playToggle(true);
}

/** Drop the marquee only; the clipboard survives for pasting. */
function clearSelection() {
  selection.clear();
  updateSelectionButtons();
}

// ---------------------------------------------------------------------------
// RLE / plaintext import & export modal
// ---------------------------------------------------------------------------

let rleModalOpen = false;
let rleReturnFocus = null;

function setRleStatus(message) {
  rleStatus.textContent = message || '';
}

function openRleModal() {
  rleReturnFocus = document.activeElement;
  rleModalOpen = true;
  rleModal.hidden = false;
  document.body.classList.add('modal-open');
  if (!rleText.value.trim()) fillRleExport();
  rleText.focus();
}

function closeRleModal() {
  rleModalOpen = false;
  rleModal.hidden = true;
  document.body.classList.remove('modal-open');
  setRleStatus('');
  if (rleReturnFocus && typeof rleReturnFocus.focus === 'function') {
    rleReturnFocus.focus();
  }
}

function fillRleExport() {
  try {
    rleText.value = exportRLE(engine);
    setRleStatus('EXPORTED TO TEXTAREA');
  } catch {
    setRleStatus('EXPORT ERROR');
  }
}

/** Accept either shape the parser may return: { cells, rule? } or a list. */
function extractPattern(parsed) {
  if (Array.isArray(parsed)) return { cells: parsed, rule: null };
  if (parsed && typeof parsed === 'object') {
    const cells = Array.isArray(parsed.cells)
      ? parsed.cells
      : Array.isArray(parsed.pattern)
        ? parsed.pattern
        : null;
    if (!cells) return null;
    const rule = typeof parsed.rule === 'string' ? parsed.rule : null;
    return { cells, rule };
  }
  return null;
}

/**
 * Centre a parsed pattern's bounding box on the current view, apply its rule
 * line (when present and valid) and restart stat tracking. Shared by the RLE
 * modal and drag-and-drop.
 * @returns {string} RULE message fragment, or '' when no rule applied
 */
function loadCellsAndRule(cells, rule) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of cells) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const centre = renderer.getCenter();
  const originX = Math.round(centre.x - (maxX - minX + 1) / 2) - minX;
  const originY = Math.round(centre.y - (maxY - minY + 1) / 2) - minY;
  engine.loadPattern(cells, originX, originY);

  let ruleMessage = '';
  if (rule && isValidRule(rule) && applyRule(rule)) {
    ruleMessage = ` · RULE ${currentRule}`;
  }
  stats.reset(engine);
  clearSelection();
  return ruleMessage;
}

function loadRleText() {
  const text = rleText.value;
  if (!text.trim()) {
    setRleStatus('NOTHING TO LOAD');
    return;
  }

  let extracted;
  try {
    extracted = extractPattern(parsePatternText(text));
  } catch {
    extracted = null;
  }
  if (!extracted || extracted.cells.length === 0) {
    setRleStatus('PARSE ERROR — CHECK FORMAT');
    audio.playToggle(false);
    return;
  }

  const ruleMessage = loadCellsAndRule(extracted.cells, extracted.rule);
  audio.playStamp();
  setRleStatus(`LOADED ${extracted.cells.length} CELLS${ruleMessage}`);
  closeRleModal();
}

async function copyRleText() {
  const text = rleText.value;
  if (!text) {
    setRleStatus('NOTHING TO COPY');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    rleText.focus();
    rleText.select();
    try {
      document.execCommand('copy');
    } catch {
      /* nothing else we can do */
    }
  }
  setRleStatus('COPIED');
}

const rleLoadBtn = $('btn-rle-load');
const rleExportBtn = $('btn-rle-export');
const rleCopyBtn = $('btn-rle-copy');
const rleCloseBtn = $('btn-rle-close');
const rleDownloadBtn = $('btn-rle-download');
const rleDownloadCellsBtn = $('btn-rle-download-cells');

function downloadBoardRle(report) {
  const name = `life-gen${engine.generation}.rle`;
  try {
    downloadTextFile(name, exportRLE(engine));
    report(`DOWNLOADED ${name.toUpperCase()}`);
  } catch {
    report('DOWNLOAD ERROR');
  }
}

function downloadBoardCells(report) {
  const name = `life-gen${engine.generation}.cells`;
  try {
    downloadTextFile(name, exportPlaintext(engine));
    report(`DOWNLOADED ${name.toUpperCase()}`);
  } catch {
    report('DOWNLOAD ERROR');
  }
}

rleLoadBtn.addEventListener('click', loadRleText);
rleExportBtn.addEventListener('click', fillRleExport);
rleCopyBtn.addEventListener('click', copyRleText);
rleCloseBtn.addEventListener('click', closeRleModal);
rleDownloadBtn.addEventListener('click', () => downloadBoardRle(setRleStatus));
rleDownloadCellsBtn.addEventListener('click', () => downloadBoardCells(setRleStatus));
rleModal.addEventListener('click', (event) => {
  if (event.target === rleModal) closeRleModal();
});

// ---------------------------------------------------------------------------
// File panel: downloads, PNG export, drag & drop and bookmarks (io.js)
// ---------------------------------------------------------------------------

function setFileStatus(message) {
  fileStatus.textContent = message || '';
}

fileDlRleBtn.addEventListener('click', () => {
  downloadBoardRle(setFileStatus);
  audio.playToggle(true);
});

fileSavePngBtn.addEventListener('click', () => {
  // Redraw without ghost or marquee so the screenshot holds only the cells.
  renderer.render(engine, null, null);
  const name = `life-gen${engine.generation}.png`;
  downloadCanvasPNG(canvas, name);
  setFileStatus(`SAVED ${name.toUpperCase()}`);
  audio.playToggle(true);
});

// --- drag & drop .rle / .cells / .lif onto the board ---

let dropDepth = 0;

function dragHasFiles(event) {
  return Boolean(
    event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'),
  );
}

boardWrap.addEventListener('dragenter', (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  dropDepth += 1;
  boardWrap.classList.add('drop-active');
});

boardWrap.addEventListener('dragover', (event) => {
  if (!dragHasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});

boardWrap.addEventListener('dragleave', (event) => {
  if (!dragHasFiles(event)) return;
  dropDepth = Math.max(0, dropDepth - 1);
  if (dropDepth === 0) boardWrap.classList.remove('drop-active');
});

boardWrap.addEventListener('drop', (event) => {
  event.preventDefault();
  dropDepth = 0;
  boardWrap.classList.remove('drop-active');
  const file = Array.from(event.dataTransfer?.files || [])[0];
  if (file) handleDroppedFile(file);
});

window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

async function handleDroppedFile(file) {
  let read;
  try {
    read = await readDroppedFile(file);
  } catch (err) {
    setFileStatus(`REJECTED — ${String(err?.message || err).toUpperCase()}`);
    audio.playToggle(false);
    return;
  }
  let extracted;
  try {
    extracted = extractPattern(parsePatternText(read.text));
  } catch {
    extracted = null;
  }
  if (!extracted || extracted.cells.length === 0) {
    setFileStatus(`PARSE ERROR — ${read.name.toUpperCase()}`);
    audio.playToggle(false);
    return;
  }
  const ruleMessage = loadCellsAndRule(extracted.cells, extracted.rule);
  audio.playStamp();
  setFileStatus(`LOADED ${read.name.toUpperCase()} · ${extracted.cells.length} CELLS${ruleMessage}`);
}

// --- localStorage bookmarks: slots 1..3 ---

const BOOKMARK_SLOTS = [1, 2, 3];

function refreshBookmarkSlots() {
  for (const { slot, data } of listBookmarks(BOOKMARK_SLOTS)) {
    const row = document.querySelector(`.bookmark-row[data-slot="${slot}"]`);
    if (row) row.classList.toggle('filled', Boolean(data && Array.isArray(data.cells)));
  }
}

function saveToBookmark(slot) {
  const ok = saveBookmark(slot, engine);
  setFileStatus(ok ? `SAVED TO SLOT ${slot}` : 'SAVE FAILED');
  refreshBookmarkSlots();
  audio.playToggle(ok);
}

function loadFromBookmark(slot) {
  const data = loadBookmark(slot);
  if (!data || !Array.isArray(data.cells)) {
    setFileStatus(`SLOT ${slot} EMPTY`);
    audio.playToggle(false);
    return;
  }
  if (typeof data.rule === 'string' && isValidRule(data.rule)) applyRule(data.rule);
  engine.setInitialState(data.cells);
  stats.reset(engine);
  clearSelection();
  fitView();
  audio.playStamp();
  setFileStatus(`LOADED SLOT ${slot} · ${engine.population} CELLS`);
}

for (const slot of BOOKMARK_SLOTS) {
  document
    .querySelector(`.bookmark-row[data-slot="${slot}"] .bm-save`)
    ?.addEventListener('click', () => saveToBookmark(slot));
  document
    .querySelector(`.bookmark-row[data-slot="${slot}"] .bm-load`)
    ?.addEventListener('click', () => loadFromBookmark(slot));
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

applyTheme(document.documentElement.classList.contains('light') ? 'light' : 'dark');
applyRule(DEFAULT_RULE);
setTool('draw');
updateSelectionButtons();
refreshBookmarkSlots();
renderer.resizeToContainer();
fitView(); // frame the startup scene
updateHud();
requestAnimationFrame(loop);
