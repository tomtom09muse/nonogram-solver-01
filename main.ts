// Nonogram solver for make.fun's nonogram-solver-01-run-20261202.
// Written from scratch in this session: an exact line solver (forward/backward
// DP over block placements), propagation to a fixed point (incremental: only
// lines touched by a change are re-solved), probing of the most constrained
// line's cells, and depth-first search that branches over whole line
// placements when a line has few of them, else over one cell. Budgets are
// counted in search nodes and line solves, never in wall-clock time, so two
// executions write identical bytes.
//
// Usage: node main.ts (reads /input/<id>/puzzle.txt, writes
// /output/<id>/solution.txt; MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// override the directories, as the kit's starter does).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Branch over a line's placements while it has at most this many.
const PLACEMENT_LIMIT = 96;
// Node budget per puzzle, by cell count: nodes = NODE_BASE + NODE_PER_CELL * cells.
const NODE_BASE = 3000;
const NODE_PER_CELL = 40;
// Line-solve budget per puzzle (safety net so one hard puzzle cannot eat the wall).
// Capped: the 60-70 puzzles need far more work than the wall allows, so their
// budget is bounded; the smaller puzzles keep a comfortable margin.
const WORK_BASE = 60000;
const WORK_PER_CELL = 20;
const WORK_CAP = 120000;
// Probing at the root: rounds until a full pass moves nothing (capped).
const PROBE_FULL_ROUNDS = 100;
// Probing deeper in the tree: only the branch line's cells, capped trials.
// 0 disables it (branching alone explores far more nodes per unit of work).
const PROBE_LIGHT_TRIALS = 0;
const PROBE_LIGHT_ROUNDS = 1;

const DEBUG = process.env.NONO_DEBUG === '1';

// ---------- scratch buffers (reused, never allocated in the hot loop) ----------
function makeScratch(maxL, maxK, W, H) {
  return {
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    cnt: new Int32Array((maxK + 1) * (maxL + 1)),
    preF: new Int32Array(maxL + 1),
    preE: new Int32Array(maxL + 1),
    fillMark: new Int32Array(maxL + 1),
    rowBuf: new Int8Array(maxL),
    rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL),
    colOut: new Int8Array(maxL),
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    rowUnknown: new Int32Array(H),
    colUnknown: new Int32Array(W),
  };
}

// ---------- exact line solving ----------
// Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY, `clue` the block
// lengths. Writes the cells every consistent placement agrees on into `out`
// (UNKNOWN where placements disagree). Returns false on contradiction.
function solveLine(line, clue, out, S) {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const W2 = L + 2;
  const { fwd, bwd, preF, preE, fillMark } = S;
  preF[0] = 0;
  preE[0] = 0;
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noF = (a, b) => preF[b] - preF[a] === 0;
  const noE = (a, b) => preE[b] - preE[a] === 0;
  // fwd[j*W1+i]: first j blocks fit in [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = noF(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = 0;
      if (i > 0 && line[i - 1] !== FILLED && fwd[base + i - 1]) {
        ok = 1;
      } else {
        const s = i - len;
        if (s >= 0 && noE(s, i)) {
          if (j === 1) {
            if (fwd[s]) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) {
            ok = 1;
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return false;
  // bwd[j*W2+i]: blocks j..k-1 fit in [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noF(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      if (i < L && line[i] !== FILLED && bwd[base + i + 1]) {
        ok = 1;
      } else {
        const e = i + len;
        if (e <= L && noE(i, e)) {
          if (j === k - 1) {
            if (bwd[k * W2 + e]) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) {
            ok = 1;
          }
        }
      }
      bwd[base + i] = ok;
    }
  }
  // Cells filled in some placement (difference array over valid block starts).
  fillMark.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noE(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    let e = false;
    if (line[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          e = true;
          break;
        }
      }
    }
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count a line's consistent placements, capped at cap+1 (sentinel for "more").
function countPlacements(line, clue, cap, S) {
  const L = line.length;
  const k = clue.length;
  const W1 = L + 1;
  const { cnt, preF, preE } = S;
  preF[0] = 0;
  preE[0] = 0;
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noF = (a, b) => preF[b] - preF[a] === 0;
  const noE = (a, b) => preE[b] - preE[a] === 0;
  for (let i = 0; i <= L; i++) cnt[i] = noF(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let v = 0;
      if (i > 0 && line[i - 1] !== FILLED) v += cnt[base + i - 1];
      const s = i - len;
      if (s >= 0 && noE(s, i)) {
        if (j === 1) v += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += cnt[prev + s - 1];
      }
      cnt[base + i] = v > cap ? cap + 1 : v;
    }
  }
  return cnt[k * W1 + L];
}

// Enumerate a line's placements (each a Uint8Array of FILLED/EMPTY), at most
// `limit` of them, in deterministic order. Call only when the count is small.
function enumPlacements(line, clue, limit) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const cur = new Uint8Array(L).fill(EMPTY);
  // minLen[j]: cells the blocks j..k-1 need at minimum (blocks + gaps).
  const minLen = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) minLen[j] = minLen[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const rec = (j, pos) => {
    if (out.length >= limit) return;
    if (j > 0 && pos - 1 < L && line[pos - 1] === FILLED) return; // gap cell must stay empty
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j];
    const last = L - minLen[j];
    for (let s = pos; s <= last; s++) {
      let bad = false;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { bad = true; break; }
      if (bad) break; // any later start keeps this filled cell in the empty run
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { bad = true; break; }
      if (bad) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (out.length >= limit) return;
    }
  };
  rec(0, 0);
  return out;
}

// Whether a fully known line matches its clue.
function lineMatches(line, clue) {
  let bi = 0;
  let run = 0;
  for (let i = 0; i <= line.length; i++) {
    const filled = i < line.length && line[i] === FILLED;
    if (filled) {
      run++;
    } else if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
      run = 0;
    }
  }
  return bi === clue.length;
}

// ---------- puzzle ----------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Count unknown cells per row/col into S.rowUnknown / S.colUnknown.
function countUnknowns(puzzle, grid, S) {
  const { width: W, height: H } = puzzle;
  S.rowUnknown.fill(0, 0, H);
  S.colUnknown.fill(0, 0, W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        S.rowUnknown[y]++;
        S.colUnknown[x]++;
      }
    }
  }
}

// Seed dirty flags from the cells that changed between `oldGrid` and `grid`
// (same size). Returns the number of changed cells.
function seedFromDiff(puzzle, oldGrid, grid, rowDirty, colDirty) {
  const { width: W, height: H } = puzzle;
  rowDirty.fill(0, 0, H);
  colDirty.fill(0, 0, W);
  let n = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (oldGrid[i] !== grid[i]) {
        rowDirty[y] = 1;
        colDirty[x] = 1;
        n++;
      }
    }
  }
  return n;
}

// Whether a fully known grid satisfies every clue.
function verifyGrid(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const line = new Int8Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) line[x] = grid[y * W + x];
    if (!lineMatches(line.subarray(0, W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + x];
    if (!lineMatches(line.subarray(0, H), cols[x])) return false;
  }
  return true;
}

// Line solving to a fixed point on `grid` (changed in place).
// seedR/seedC are dirty flags (Uint8Array) or null for "everything dirty".
// Returns 'solved' | 'stuck' | 'contradiction' | 'budget'.
// S.work counts line solves; S.workBudget caps them.
function propagate(puzzle, grid, S, seedR, seedC) {
  const { width: W, height: H, rows, cols } = puzzle;
  const { rowBuf, rowOut, colBuf, colOut, rowDirty, colDirty } = S;
  // Views of the exact line lengths: the buffers are maxL long, but a column
  // is H cells (a row W cells); solveLine reads line.length, so passing the
  // whole buffer would solve a line with stale trailing cells.
  const rowLine = rowBuf.subarray(0, W);
  const rowOutLine = rowOut.subarray(0, W);
  const colLine = colBuf.subarray(0, H);
  const colOutLine = colOut.subarray(0, H);
  if (seedR) {
    rowDirty.set(seedR.subarray(0, H));
    colDirty.set(seedC.subarray(0, W));
  } else {
    rowDirty.fill(1, 0, H);
    colDirty.fill(1, 0, W);
  }
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowLine[x] = grid[y * W + x];
        if (rowLine[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++S.work > S.workBudget) return 'budget';
      if (!solveLine(rowLine, rows[y], rowOutLine, S)) return 'contradiction';
      let stillUnknown = 0;
      for (let x = 0; x < W; x++) {
        if (rowOutLine[x] === UNKNOWN) stillUnknown++;
        if (rowOutLine[x] !== rowLine[x]) {
          grid[y * W + x] = rowOutLine[x];
          colDirty[x] = 1;
          more = true;
        }
      }
      if (stillUnknown === 0 && !lineMatches(rowOutLine, rows[y])) return 'contradiction';
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colLine[y] = grid[y * W + x];
        if (colLine[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++S.work > S.workBudget) return 'budget';
      if (!solveLine(colLine, cols[x], colOutLine, S)) return 'contradiction';
      let stillUnknown = 0;
      for (let y = 0; y < H; y++) {
        if (colOutLine[y] === UNKNOWN) stillUnknown++;
        if (colOutLine[y] !== colLine[y]) {
          grid[y * W + x] = colOutLine[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
      if (stillUnknown === 0 && !lineMatches(colOutLine, cols[x])) return 'contradiction';
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

// The branch line: the row or column with the fewest unknown cells.
// Returns {isRow, idx, count} or null when the grid is full.
function branchLine(puzzle, grid, S) {
  const { width: W, height: H } = puzzle;
  countUnknowns(puzzle, grid, S);
  let isRow = true;
  let idx = -1;
  let best = Infinity;
  for (let y = 0; y < H; y++) {
    if (S.rowUnknown[y] > 0 && S.rowUnknown[y] < best) {
      best = S.rowUnknown[y];
      idx = y;
      isRow = true;
    }
  }
  for (let x = 0; x < W; x++) {
    if (S.colUnknown[x] > 0 && S.colUnknown[x] < best) {
      best = S.colUnknown[x];
      idx = x;
      isRow = false;
    }
  }
  if (idx < 0) return null;
  return { isRow, idx, count: best };
}

// Extract a line's current cells into a fresh Int8Array.
function getLine(puzzle, grid, isRow, idx) {
  const { width: W, height: H } = puzzle;
  const len = isRow ? W : H;
  const line = new Int8Array(len);
  if (isRow) {
    for (let x = 0; x < W; x++) line[x] = grid[idx * W + x];
  } else {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + idx];
  }
  return line;
}

// One probe trial: set `cell` to `v` on a copy and propagate (seeded).
// Returns {status, grid} with grid the propagated copy (null on contradiction).
function probeTrial(puzzle, grid, S, cell, v) {
  const { width: W, height: H } = puzzle;
  const y = (cell / W) | 0;
  const x = cell % W;
  const g = grid.slice();
  g[cell] = v;
  const seedR = new Uint8Array(H);
  const seedC = new Uint8Array(W);
  seedR[y] = 1;
  seedC[x] = 1;
  const st = propagate(puzzle, g, S, seedR, seedC);
  return { status: st, grid: st === 'contradiction' ? null : g };
}

// Apply a trial's propagated grid to `grid` (in place) and re-propagate from
// the changed cells. Returns the propagation status.
function applyTrial(puzzle, grid, S, trialGrid) {
  const before = grid.slice();
  grid.set(trialGrid);
  seedFromDiff(puzzle, before, grid, S.rowDirty, S.colDirty);
  return propagate(puzzle, grid, S, S.rowDirty, S.colDirty);
}

// Probe one cell both ways. Returns 'solved' | 'stuck' | 'contradiction' |
// 'budget' | 'progress' ('progress' = the grid changed; callers re-propagate
// or restart as needed). `grid` is changed in place on progress.
function probeCell(puzzle, grid, S, cell) {
  const a = probeTrial(puzzle, grid, S, cell, FILLED);
  if (a.status === 'budget') return 'budget';
  if (a.status === 'solved') {
    grid.set(a.grid);
    return 'solved';
  }
  const b = probeTrial(puzzle, grid, S, cell, EMPTY);
  if (b.status === 'budget') return 'budget';
  if (b.status === 'solved') {
    grid.set(b.grid);
    return 'solved';
  }
  if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
  if (a.status === 'contradiction' || b.status === 'contradiction') {
    const good = a.status === 'contradiction' ? b.grid : a.grid;
    const st = applyTrial(puzzle, grid, S, good);
    if (st === 'budget') return 'budget';
    if (st === 'solved') return 'solved';
    if (st === 'contradiction') return 'contradiction';
    return 'progress';
  }
  // Both stalled: set the cells both trials agree on.
  const before = grid.slice();
  let any = false;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
      grid[i] = a.grid[i];
      any = true;
    }
  }
  if (!any) return 'stuck';
  seedFromDiff(puzzle, before, grid, S.rowDirty, S.colDirty);
  const st = propagate(puzzle, grid, S, S.rowDirty, S.colDirty);
  if (st === 'budget') return 'budget';
  if (st === 'solved') return 'solved';
  if (st === 'contradiction') return 'contradiction';
  return 'progress';
}

// Full probing over every unknown cell, until a full pass moves nothing.
// Stops early when a round sets almost nothing for a lot of work (a puzzle
// probing cannot crack). Returns 'solved' | 'stuck' | 'contradiction' | 'budget'.
function probeFull(puzzle, grid, S) {
  for (let round = 0; round < PROBE_FULL_ROUNDS; round++) {
    let moved = false;
    let progressCells = 0;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const r = probeCell(puzzle, grid, S, cell);
      if (r === 'budget') return 'budget';
      if (r === 'solved') return 'solved';
      if (r === 'contradiction') return 'contradiction';
      if (r === 'progress') {
        moved = true;
        progressCells++;
      }
    }
    if (DEBUG) {
      let unk = 0;
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unk++;
      console.error('probeFull round', round, 'unknown', unk, 'work', S.work, 'progressCells', progressCells);
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

// Light probing over the branch line's unknown cells only.
// Returns 'solved' | 'stuck' | 'contradiction' | 'budget'.
function probeLight(puzzle, grid, S) {
  for (let round = 0; round < PROBE_LIGHT_ROUNDS; round++) {
    const bl = branchLine(puzzle, grid, S);
    if (!bl) return 'stuck';
    const { width: W } = puzzle;
    const line = getLine(puzzle, grid, bl.isRow, bl.idx);
    let trials = 0;
    let moved = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] !== UNKNOWN) continue;
      if (trials + 2 > PROBE_LIGHT_TRIALS) return 'stuck';
      const cell = bl.isRow ? bl.idx * W + i : i * W + bl.idx;
      trials += 2;
      const r = probeCell(puzzle, grid, S, cell);
      if (r === 'budget') return 'budget';
      if (r === 'solved') return 'solved';
      if (r === 'contradiction') return 'contradiction';
      if (r === 'progress') {
        moved = true;
        break;
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

// Depth-first search for one solution. Returns the solved grid or null.
// seedR/seedC seed the first propagation (null = everything dirty).
function dfs(puzzle, grid, S, seedR, seedC, depth) {
  let status = propagate(puzzle, grid, S, seedR, seedC);
  if (status === 'solved') return grid;
  if (status !== 'stuck') return null;
  // Probe before branching: full probing at the root, light probing deeper.
  status = depth === 0 ? probeFull(puzzle, grid, S) : probeLight(puzzle, grid, S);
  if (status === 'solved') return grid;
  if (status !== 'stuck') return null;
  if (S.nodes <= 0) return null;
  S.nodes--;
  const { width: W, height: H, rows, cols } = puzzle;
  const bl = branchLine(puzzle, grid, S);
  if (!bl) return null;
  const clue = bl.isRow ? rows[bl.idx] : cols[bl.idx];
  const line = getLine(puzzle, grid, bl.isRow, bl.idx);
  const n = countPlacements(line, clue, PLACEMENT_LIMIT, S);
  if (n >= 1 && n <= PLACEMENT_LIMIT) {
    const placements = enumPlacements(line, clue, PLACEMENT_LIMIT);
    for (const p of placements) {
      const g = grid.slice();
      const seedR = new Uint8Array(H);
      const seedC = new Uint8Array(W);
      if (bl.isRow) {
        for (let x = 0; x < W; x++) g[bl.idx * W + x] = p[x];
        seedC.fill(1);
      } else {
        for (let y = 0; y < H; y++) g[y * W + bl.idx] = p[y];
        seedR.fill(1);
      }
      const r = dfs(puzzle, g, S, seedR, seedC, depth + 1);
      if (r) return r;
      if (S.nodes <= 0 || S.work > S.workBudget) return null;
    }
    return null;
  }
  // Too many placements: branch on the first unknown cell of the line.
  let cell = -1;
  if (bl.isRow) {
    for (let x = 0; x < W; x++) {
      if (grid[bl.idx * W + x] === UNKNOWN) {
        cell = bl.idx * W + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + bl.idx] === UNKNOWN) {
        cell = y * W + bl.idx;
        break;
      }
    }
  }
  if (cell < 0) return null;
  const y = (cell / W) | 0;
  const x = cell % W;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const seedR = new Uint8Array(H);
    const seedC = new Uint8Array(W);
    seedR[y] = 1;
    seedC[x] = 1;
    const r = dfs(puzzle, g, S, seedR, seedC, depth + 1);
    if (r) return r;
    if (S.nodes <= 0 || S.work > S.workBudget) return null;
  }
  return null;
}

function solvePuzzle(puzzle) {
  const cells = puzzle.width * puzzle.height;
  const maxL = Math.max(puzzle.width, puzzle.height);
  let maxK = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) maxK = Math.max(maxK, c.length);
  const S = makeScratch(maxL, maxK, puzzle.width, puzzle.height);
  S.work = 0;
  S.nodes = NODE_BASE + NODE_PER_CELL * cells;
  S.workBudget = Math.min(WORK_BASE + WORK_PER_CELL * cells, WORK_CAP);
  const grid = new Int8Array(cells);
  const solved = dfs(puzzle, grid, S, null, null, 0);
  return {
    grid: solved ?? grid,
    solved: solved !== null,
    nodesLeft: S.nodes,
    work: S.work,
  };
}

// ---------- main (MAKEFUN_RUN_MAIN=0 skips it, e.g. when imported by a unit test) ----------
if (process.env.MAKEFUN_RUN_MAIN !== '0') {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    const { grid, solved, nodesLeft, work } = solvePuzzle(puzzle);
    if (DEBUG) console.error(id, puzzle.width + 'x' + puzzle.height, 'solved:', solved, 'work:', work, 'nodesLeft:', nodesLeft);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

export { solveLine, countPlacements, enumPlacements, solvePuzzle, readPuzzle, propagate, probeFull, probeLight, makeScratch, UNKNOWN, FILLED, EMPTY };
