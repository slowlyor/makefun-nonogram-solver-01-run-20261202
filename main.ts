// Nonogram solver for make.fun's nonogram-solver-01-run-20261202 bounty.
// Solves a set of 10 nonograms in one run: reads /input/<id>/puzzle.txt,
// writes /output/<id>/solution.txt ('#' filled, '.' empty, one line per row).
//
// Design (from first principles, no copied solver code):
//  - Exact line solving by forward/backward dynamic programming: for each
//    row/column it computes, per cell, whether "filled" and whether "empty"
//    can occur in any placement consistent with the known cells and the
//    clue. Cells with only one possibility are forced.
//  - Propagation to a fixpoint over a worklist (only lines touching a
//    changed cell are re-solved), seeded incrementally so a search node
//    costs a few line solves instead of a full sweep.
//  - Depth-first search with backtracking when propagation stalls: probe
//    the most constrained line first (try each unknown cell both ways; a
//    contradiction forces the other value), then branch on a whole line
//    when its feasible placements are few (each placement fixes many cells
//    at once), else on a single cell of the most constrained line, filled
//    first (planted density is ~0.5-0.66, so filled is the likelier value).
//  - Deterministic by construction: the search is budgeted by WORK (counted
//    line solves and DFS nodes), never by the wall clock. No clock, no
//    randomness, no environment reads beyond the input/output directories,
//    so two runs are byte-identical.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// ---------------------------------------------------------------------------
// Exact line solver
// ---------------------------------------------------------------------------
// known: Int8Array of length n, cells -1 unknown / 0 empty / 1 filled.
// blocks: the clue, e.g. [4, 1, 2].
// Returns an Int8Array of deductions (same coding, -1 = still unknown) or
// null when no placement satisfies the clue with the known cells.
//
// Method: A[i][j] = the first j blocks fit inside cells 0..i-1 with cell
// i-1 empty (i == 0 counts as a boundary); B[i][j] = the first j blocks fit
// with block j-1 ending exactly at i-1; C[i][j] = blocks j..k-1 fit inside
// cells i..n-1 with cell i-1 empty. A cell can be empty iff some j has
// A[i][j] and C[i+1][j] with the cell empty-able; it can be filled iff some
// block j placed at some start s covers it (A[s][j], the block's cells all
// fillable, and a gap cell plus C[s+b+1][j+1] after it, or the block ends
// the line as the last one). All three tables are O(n*k); the filled sweep
// marks covered ranges with a difference array, so the whole line solve
// stays O(n*k).
// Scratch tables for solveLine, grown once and reused across calls: the
// line solver never re-enters itself, so one shared set is safe, and it
// avoids allocating (and garbage-collecting) three (n+1)*(k+1) tables per
// call during a long search.
let scrA = new Uint8Array(0);
let scrB = new Uint8Array(0);
let scrC = new Uint8Array(0);
let scrDiff = new Int32Array(0);
let scrFill = new Int32Array(0);
let scrAc = new Float64Array(0);
let scrBc = new Float64Array(0);
let scrCc = new Float64Array(0);

function solveLine(known: Int8Array, blocks: number[]): Int8Array | null {
  const n = known.length;
  const k = blocks.length;
  const W = k + 1;
  const need = (n + 1) * W;
  if (scrA.length < need) {
    scrA = new Uint8Array(need);
    scrB = new Uint8Array(need);
    scrC = new Uint8Array(need);
  }
  if (scrDiff.length < n + 1) scrDiff = new Int32Array(n + 1);
  if (scrFill.length < n + 1) scrFill = new Int32Array(n + 1);
  const A = scrA.subarray(0, need);
  const B = scrB.subarray(0, need);
  const C = scrC.subarray(0, need);
  const diff = scrDiff.subarray(0, n + 1);
  const fillPref = scrFill.subarray(0, n + 1);
  A.fill(0);
  B.fill(0);
  C.fill(0);
  diff.fill(0);
  // fillPref[i] = number of cells in 0..i-1 that cannot be filled.
  fillPref[0] = 0;
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i]! + (known[i] === EMPTY ? 1 : 0);
  const blockFits = (s: number, b: number): boolean =>
    s + b <= n && fillPref[s + b]! - fillPref[s]! === 0;

  // A[i][j]: first j blocks fit in cells 0..i-1 with cell i-1 empty (i == 0
  // counts as a boundary). B[i][j]: first j blocks fit in 0..i-1 with block
  // j-1 ending exactly at i-1. C[i][j]: blocks j..k-1 fit in cells i..n-1
  // with cell i-1 empty (i == 0 counts as a boundary). A block is always
  // followed by a gap cell unless it ends at the line's end, so two blocks
  // can never touch.
  A[0] = 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= k; j++) {
      if (known[i - 1] !== FILLED && (A[(i - 1) * W + j] || B[(i - 1) * W + j])) {
        A[i * W + j] = 1;
      }
      if (j >= 1) {
        const b = blocks[j - 1]!;
        const s = i - b;
        if (s >= 0 && blockFits(s, b) && A[s * W + (j - 1)]) B[i * W + j] = 1;
      }
    }
  }
  if (!A[n * W + k] && !B[n * W + k]) return null;

  C[n * W + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = 0; j <= k; j++) {
      let ok = 0;
      if (known[i] !== FILLED && C[(i + 1) * W + j]) ok = 1;
      if (!ok && j < k) {
        const b = blocks[j]!;
        if (blockFits(i, b)) {
          if (i + b === n) {
            if (j + 1 === k) ok = 1;
          } else if (known[i + b] !== FILLED && C[(i + b + 1) * W + (j + 1)]) {
            ok = 1;
          }
        }
      }
      C[i * W + j] = ok;
    }
  }

  const out = new Int8Array(n);
  // Empty possibility: (A[i][j] || B[i][j]) && cell i empty && C[i+1][j]
  // for some j. B[i][j] covers the cell being the gap right after block
  // j-1 ends at i-1; A[i][j] covers it following an empty cell.
  const emptyOk = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (known[i] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if ((A[i * W + j] || B[i * W + j]) && C[(i + 1) * W + j]) {
        emptyOk[i] = 1;
        break;
      }
    }
  }
  // Filled possibility: range-mark every cell covered by a feasible block.
  // A block starting at s is feasible when A[s][j] holds, its cells are
  // fillable, and what follows it fits: either it ends the line as the last
  // block, or a gap cell and C[s+b+1][j+1].
  for (let j = 0; j < k; j++) {
    const b = blocks[j]!;
    for (let s = 0; s + b <= n; s++) {
      if (!A[s * W + j] || !blockFits(s, b)) continue;
      let rest = 0;
      if (s + b === n) {
        if (j + 1 === k) rest = 1;
      } else if (known[s + b] !== FILLED && C[(s + b + 1) * W + (j + 1)]) {
        rest = 1;
      }
      if (rest) {
        diff[s]! += 1;
        diff[s + b]! -= 1;
      }
    }
  }
  let cover = 0;
  for (let i = 0; i < n; i++) {
    cover += diff[i]!;
    const filledOk = cover > 0;
    if (!emptyOk[i] && !filledOk) return null; // unreachable: feasibility held
    if (!emptyOk[i]) out[i] = FILLED;
    else if (!filledOk) out[i] = EMPTY;
    else out[i] = UNKNOWN;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Line placement counting (for choosing the most informative branch cell)
// ---------------------------------------------------------------------------
// Counts placements instead of enumerating them: Ac/Bc/Cc mirror the A/B/C
// feasibility tables but hold capped counts, so the total number of
// placements and, per cell, how many of them fill it are both O(n*k).
// A cell whose fill share is nearest one half splits the line's placements
// most evenly, so branching on it prunes hardest. Counts saturate at
// COUNT_CAP: only the ratios matter, not the exact totals.
const COUNT_CAP = 1e15;

function lineFillShares(
  known: Int8Array,
  blocks: number[],
): { total: number; share: Float64Array } | null {
  const n = known.length;
  const k = blocks.length;
  const W = k + 1;
  const need = (n + 1) * W;
  // Count tables, reused across calls like the feasibility scratch.
  if (scrAc.length < need) {
    scrAc = new Float64Array(need);
    scrBc = new Float64Array(need);
    scrCc = new Float64Array(need);
  }
  const Ac = scrAc.subarray(0, need);
  const Bc = scrBc.subarray(0, need);
  const Cc = scrCc.subarray(0, need);
  Ac.fill(0);
  Bc.fill(0);
  Cc.fill(0);
  const fillPref = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) fillPref[i + 1] = fillPref[i]! + (known[i] === EMPTY ? 1 : 0);
  const blockFits = (s: number, b: number): boolean =>
    s + b <= n && fillPref[s + b]! - fillPref[s]! === 0;
  const capAdd = (a: number, b: number): number => {
    const s = a + b;
    return s > COUNT_CAP ? COUNT_CAP : s;
  };
  const capMul = (a: number, b: number): number => {
    if (a === 0 || b === 0) return 0;
    const p = a * b;
    return p > COUNT_CAP ? COUNT_CAP : p;
  };

  Ac[0] = 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= k; j++) {
      if (known[i - 1] !== FILLED) {
        Ac[i * W + j] = capAdd(Ac[(i - 1) * W + j]!, Bc[(i - 1) * W + j]!);
      }
      if (j >= 1) {
        const b = blocks[j - 1]!;
        const s = i - b;
        if (s >= 0 && blockFits(s, b)) Bc[i * W + j] = Ac[s * W + (j - 1)]!;
      }
    }
  }
  const total = capAdd(Ac[n * W + k]!, Bc[n * W + k]!);
  if (total === 0) return null;

  Cc[n * W + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = 0; j <= k; j++) {
      let v = 0;
      if (known[i] !== FILLED) v = Cc[(i + 1) * W + j]!;
      if (j < k) {
        const b = blocks[j]!;
        if (blockFits(i, b)) {
          if (i + b === n) {
            if (j + 1 === k) v = capAdd(v, 1);
          } else if (known[i + b] !== FILLED) {
            v = capAdd(v, Cc[(i + b + 1) * W + (j + 1)]!);
          }
        }
      }
      Cc[i * W + j] = v;
    }
  }

  // fillCount[i] = placements where cell i is filled, via a block j placed
  // at a start s covering i.
  const fillCount = new Float64Array(n);
  for (let j = 0; j < k; j++) {
    const b = blocks[j]!;
    for (let s = 0; s + b <= n; s++) {
      if (!blockFits(s, b)) continue;
      const before = Ac[s * W + j]!;
      if (before === 0) continue;
      let after = 0;
      if (s + b === n) {
        if (j + 1 === k) after = 1;
      } else if (known[s + b] !== FILLED) {
        after = Cc[(s + b + 1) * W + (j + 1)]!;
      }
      if (after === 0) continue;
      const ways = capMul(before, after);
      for (let i = s; i < s + b; i++) {
        fillCount[i] = capAdd(fillCount[i]!, ways);
      }
    }
  }
  const share = new Float64Array(n);
  for (let i = 0; i < n; i++) share[i] = fillCount[i]! / total;
  return { total, share };
}
// All assignments of a line consistent with its known cells and clue, up to
// cap+1 of them. Returns null when there are more than cap placements (or
// the enumeration work exceeds its step budget): the caller then treats the
// line as too loose to branch on.
function enumeratePlacements(
  known: Int8Array,
  blocks: number[],
  cap: number,
): Int8Array[] | null {
  const n = known.length;
  const k = blocks.length;
  const out: Int8Array[] = [];
  const cur = new Int8Array(n);
  let steps = 0;
  let aborted = false;
  // minLen[j] = fewest cells blocks j..k-1 need (blocks plus the gaps).
  const minLen = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) {
    minLen[j] = minLen[j + 1]! + blocks[j]! + (j + 1 < k ? 1 : 0);
  }
  const rec = (pos: number, j: number): void => {
    if (aborted || out.length > cap) {
      aborted = true;
      return;
    }
    if (++steps > 60000) {
      aborted = true;
      return;
    }
    if (j === k) {
      for (let i = pos; i < n; i++) {
        if (known[i] === FILLED) return;
        cur[i] = 0;
      }
      out.push(cur.slice());
      return;
    }
    const b = blocks[j]!;
    for (let s = pos; s + minLen[j]! <= n; s++) {
      // Cells pos..s-1 are the gap before this block: all must be empty-able.
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (known[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break; // a larger s keeps that filled cell in the gap too
      for (let i = s; i < s + b; i++) {
        if (known[i] === EMPTY) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let i = s; i < s + b; i++) cur[i] = 1;
      if (j + 1 < k) {
        // The gap cell after this block must be empty-able.
        if (known[s + b] === FILLED) {
          for (let i = s; i < s + b; i++) cur[i] = 0;
          continue;
        }
        cur[s + b] = 0;
        rec(s + b + 1, j + 1);
      } else {
        rec(s + b, j + 1);
      }
      for (let i = s; i < s + b; i++) cur[i] = 0;
      if (aborted) return;
    }
  };
  rec(0, 0);
  if (aborted || out.length > cap) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Puzzle + propagation
// ---------------------------------------------------------------------------
interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

// Work budget: counted in line solves (global) and DFS nodes (per puzzle).
// Deterministic: the same budget is spent on every run, whatever the machine.
let workUnits = 0;
let budgetHit = false; // set when propagate bails on the work budget, so a
// false return from propagate is not mistaken for a contradiction.
const WORK_BUDGET = 450000; // line solves across the whole set (~16 s at the
// measured rate on this machine; well inside the 60 s wall, with room for
// a slower grader and a harder final set)
const NODES_PER_PUZZLE = 200000; // DFS nodes per puzzle
// Line solves one puzzle may spend. A hard puzzle cannot eat the whole
// set's budget and starve the puzzles after it; the global budget still
// binds overall.
const PER_PUZZLE_WORK = 200000;
let puzzleWorkLimit = Infinity; // workUnits value where this puzzle stops

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let r = 0; r < height!; r++) rows.push(clue(lines[1 + r]!));
  for (let c = 0; c < width!; c++) cols.push(clue(lines[1 + height! + c]!));
  return { width: width!, height: height!, rows, cols };
}

class Solver {
  p: Puzzle;
  grid: Int8Array; // height*width, -1/0/1
  nodes = 0;

  constructor(p: Puzzle) {
    this.p = p;
    this.grid = new Int8Array(p.width * p.height).fill(UNKNOWN);
  }

  // Propagate to a fixpoint, starting from the seeded lines only. A search
  // node seeds just the lines through its branched cell(s), so each node
  // costs a few line solves instead of a full sweep. Returns false on
  // contradiction. grid is mutated in place.
  propagate(grid: Int8Array, seed: number[]): boolean {
    const { width: w, height: h } = this.p;
    const total = w + h;
    const inQueue = new Uint8Array(total);
    const queue: number[] = [];
    for (const id of seed) {
      if (!inQueue[id]) {
        queue.push(id);
        inQueue[id] = 1;
      }
    }
    const lineBuf = new Int8Array(Math.max(w, h));
    let head = 0;
    while (head < queue.length) {
      if (workUnits >= WORK_BUDGET || workUnits >= puzzleWorkLimit) {
        budgetHit = true;
        return false;
      }
      const id = queue[head++]!;
      inQueue[id] = 0;
      const isRow = id < h;
      const len = isRow ? w : h;
      const clue = isRow ? this.p.rows[id]! : this.p.cols[id - h]!;
      for (let i = 0; i < len; i++) {
        lineBuf[i] = isRow ? grid[id * w + i]! : grid[i * w + (id - h)]!;
      }
      workUnits++;
      const ded = solveLine(lineBuf.subarray(0, len), clue);
      if (ded === null) return false;
      for (let i = 0; i < len; i++) {
        const v = ded[i]!;
        if (v === UNKNOWN) continue;
        const idx = isRow ? id * w + i : i * w + (id - h);
        if (grid[idx] === UNKNOWN) {
          grid[idx] = v;
          // The perpendicular line through this cell may now deduce more.
          const perp = isRow ? h + i : i;
          if (!inQueue[perp]) {
            queue.push(perp);
            inQueue[perp] = 1;
          }
        } else if (grid[idx] !== v) {
          return false;
        }
      }
    }
    return true;
  }

  // Pick the branch cell: the unknown cell of the line (row or column) with
  // the fewest unknown cells (most constrained first). Returns cell index or -1.
  pickCell(grid: Int8Array): number {
    const { width: w, height: h } = this.p;
    let bestLine = -1; // < h: row, >= h: column (id - h)
    let bestUnknown = Infinity;
    for (let r = 0; r < h; r++) {
      let u = 0;
      for (let c = 0; c < w; c++) if (grid[r * w + c] === UNKNOWN) u++;
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = r;
      }
    }
    for (let c = 0; c < w; c++) {
      let u = 0;
      for (let r = 0; r < h; r++) if (grid[r * w + c] === UNKNOWN) u++;
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = h + c;
      }
    }
    if (bestLine === -1) return -1;
    if (bestLine < h) {
      for (let c = 0; c < w; c++) if (grid[bestLine * w + c] === UNKNOWN) return bestLine * w + c;
    } else {
      const c = bestLine - h;
      for (let r = 0; r < h; r++) if (grid[r * w + c] === UNKNOWN) return r * w + c;
    }
    return -1;
  }

  // Probing: on the most constrained line, try each unknown cell both ways
  // with propagation. When one value contradicts, the other is forced.
  // Returns the number of cells fixed, -1 on a genuine contradiction, and
  // 0 when probing stopped early (line too loose, or the work budget ran
  // out — budgetHit is then set, and nothing was forced wrongly).
  // A single pass can fix several cells; the caller repeats it while it
  // keeps making progress, since one fix can unlock another.
  probe(grid: Int8Array): number {
    const { width: w, height: h } = this.p;
    // Most constrained line: fewest unknown cells.
    let bestLine = -1;
    let bestUnknown = Infinity;
    let bestCells: number[] = [];
    for (let r = 0; r < h; r++) {
      const cells: number[] = [];
      for (let c = 0; c < w; c++) if (grid[r * w + c] === UNKNOWN) cells.push(r * w + c);
      if (cells.length > 0 && cells.length < bestUnknown) {
        bestUnknown = cells.length;
        bestLine = r;
        bestCells = cells;
      }
    }
    for (let c = 0; c < w; c++) {
      const cells: number[] = [];
      for (let r = 0; r < h; r++) if (grid[r * w + c] === UNKNOWN) cells.push(r * w + c);
      if (cells.length > 0 && cells.length < bestUnknown) {
        bestUnknown = cells.length;
        bestLine = h + c;
        bestCells = cells;
      }
    }
    if (bestLine === -1 || bestUnknown > 12) return 0;
    let fixed = 0;
    for (const cell of bestCells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (workUnits >= WORK_BUDGET) return fixed;
      const r = Math.floor(cell / w);
      const c = cell % w;
      for (const v of [FILLED, EMPTY]) {
        const trial = grid.slice();
        trial[cell] = v;
        if (!this.propagate(trial, [r, h + c])) {
          if (budgetHit) return fixed; // budget, not a contradiction
          // v contradicts: force the other value.
          grid[cell] = v === FILLED ? EMPTY : FILLED;
          fixed++;
          if (!this.propagate(grid, [r, h + c])) {
            return budgetHit ? fixed : -1;
          }
          break;
        }
      }
    }
    return fixed;
  }

  // The most informative unknown cell: on the most constrained line (fewest
  // unknowns), the cell whose fill share is nearest one half, so branching
  // on it splits that line's placements most evenly. Returns the cell index
  // and its fill share (the likelier value is tried first).
  pickEntropyCell(grid: Int8Array): { cell: number; share: number } | null {
    const { width: w, height: h } = this.p;
    let bestLine = -1;
    let bestUnknown = Infinity;
    for (let r = 0; r < h; r++) {
      let u = 0;
      for (let c = 0; c < w; c++) if (grid[r * w + c] === UNKNOWN) u++;
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = r;
      }
    }
    for (let c = 0; c < w; c++) {
      let u = 0;
      for (let r = 0; r < h; r++) if (grid[r * w + c] === UNKNOWN) u++;
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = h + c;
      }
    }
    if (bestLine === -1) return null;
    const isRow = bestLine < h;
    const len = isRow ? w : h;
    const clue = isRow ? this.p.rows[bestLine]! : this.p.cols[bestLine - h]!;
    const known = new Int8Array(len);
    for (let i = 0; i < len; i++) {
      known[i] = isRow ? grid[bestLine * w + i]! : grid[i * w + (bestLine - h)]!;
    }
    const counted = lineFillShares(known, clue);
    if (counted === null) return null;
    let bestCell = -1;
    let bestDist = Infinity;
    let bestShare = 0.5;
    for (let i = 0; i < len; i++) {
      const idx = isRow ? bestLine * w + i : i * w + (bestLine - h);
      if (grid[idx] !== UNKNOWN) continue;
      const dist = Math.abs(counted.share[i]! - 0.5);
      if (dist < bestDist) {
        bestDist = dist;
        bestCell = idx;
        bestShare = counted.share[i]!;
      }
    }
    if (bestCell === -1) return null;
    return { cell: bestCell, share: bestShare };
  }

  // Depth-first search on a grid that propagation already settled. Returns
  // a solved grid or null. Depth is capped so a pathological puzzle cannot
  // overflow the call stack and kill the whole set; the budget fallback
  // still emits a valid grid.
  search(grid: Int8Array, depth = 0): Int8Array | null {
    if (depth > 1500) return null;
    // Probe while it keeps fixing cells (a few rounds at most).
    for (let round = 0; round < 4; round++) {
      const fixed = this.probe(grid);
      if (fixed < 0) return null;
      const cell = this.pickCell(grid);
      if (cell === -1) return grid; // fully assigned and consistent
      if (fixed === 0) break;
      if (++this.nodes > NODES_PER_PUZZLE || workUnits >= WORK_BUDGET) return null;
    }
    const cell = this.pickCell(grid);
    if (cell === -1) return grid;
    if (++this.nodes > NODES_PER_PUZZLE || workUnits >= WORK_BUDGET) return null;
    const { width: w, height: h } = this.p;

    // Line branching: if the most constrained line has only a few feasible
    // placements, try each whole placement in turn. One placement fixes
    // many cells at once, so this prunes far harder than branching on a
    // single cell.
    const branch = this.pickLineBranch(grid);
    if (branch !== null) {
      const { lineId, placements } = branch;
      const isRow = lineId < h;
      for (const placement of placements) {
        const next = grid.slice();
        const seed: number[] = [];
        const seen = new Uint8Array(w + h);
        for (let i = 0; i < placement.length; i++) {
          const v = placement[i]!;
          const idx = isRow ? lineId * w + i : i * w + (lineId - h);
          if (next[idx] === UNKNOWN) {
            next[idx] = v;
            // The perpendicular line through this newly set cell.
            const perp = isRow ? h + i : i;
            if (!seen[perp]) {
              seen[perp] = 1;
              seed.push(perp);
            }
          }
        }
        const ok = this.propagate(next, seed);
        if (!ok) {
          if (budgetHit) return null;
          continue;
        }
        const solved = this.search(next, depth + 1);
        if (solved !== null) return solved;
        if (this.nodes > NODES_PER_PUZZLE || workUnits >= WORK_BUDGET) return null;
      }
      return null;
    }

    // Cell branching fallback: the most informative cell of the most
    // constrained line, likelier value first (its line's fill share).
    const entropy = this.pickEntropyCell(grid);
    const branchCell = entropy !== null ? entropy.cell : cell;
    const firstValue =
      entropy !== null && entropy.share < 0.5 ? EMPTY : FILLED;
    const r = Math.floor(branchCell / w);
    const c = branchCell % w;
    for (const v of [firstValue, 1 - firstValue]) {
      const next = grid.slice();
      next[branchCell] = v;
      if (!this.propagate(next, [r, h + c])) {
        if (budgetHit) return null;
        continue;
      }
      const solved = this.search(next, depth + 1);
      if (solved !== null) return solved;
      if (this.nodes > NODES_PER_PUZZLE || workUnits >= WORK_BUDGET) return null;
    }
    return null;
  }

  // The most constrained line (fewest unknowns) and its placements, when
  // there are between 2 and 64 of them. Null when the line is already
  // settled, has exactly one placement (propagation would have fixed it),
  // or is too loose to branch on.
  pickLineBranch(
    grid: Int8Array,
  ): { lineId: number; placements: Int8Array[] } | null {
    const { width: w, height: h } = this.p;
    let bestLine = -1;
    let bestUnknown = Infinity;
    const countUnknown = (isRow: boolean, id: number): number => {
      let u = 0;
      if (isRow) {
        for (let c = 0; c < w; c++) if (grid[id * w + c] === UNKNOWN) u++;
      } else {
        for (let r = 0; r < h; r++) if (grid[r * w + id] === UNKNOWN) u++;
      }
      return u;
    };
    for (let r = 0; r < h; r++) {
      const u = countUnknown(true, r);
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = r;
      }
    }
    for (let c = 0; c < w; c++) {
      const u = countUnknown(false, c);
      if (u > 0 && u < bestUnknown) {
        bestUnknown = u;
        bestLine = h + c;
      }
    }
    if (bestLine === -1) return null;
    const isRow = bestLine < h;
    const len = isRow ? w : h;
    const clue = isRow ? this.p.rows[bestLine]! : this.p.cols[bestLine - h]!;
    const known = new Int8Array(len);
    for (let i = 0; i < len; i++) {
      known[i] = isRow ? grid[bestLine * w + i]! : grid[i * w + (bestLine - h)]!;
    }
    const placements = enumeratePlacements(known, clue, 64);
    if (placements === null || placements.length < 2) return null;
    return { lineId: bestLine, placements };
  }

  solve(): Int8Array {
    const { width: w, height: h } = this.p;
    const all: number[] = [];
    for (let i = 0; i < w + h; i++) all.push(i);
    if (this.propagate(this.grid, all)) {
      const solved = this.search(this.grid, 0);
      if (solved !== null) return solved;
    }
    // Budget exhausted or (unexpectedly) no solution: emit a well-formed
    // grid so the instance still counts as answered; unknowns become empty.
    const g = this.grid.slice();
    for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) g[i] = EMPTY;
    return g;
  }
}

// ---------------------------------------------------------------------------
// Driver: one run over the whole set
// ---------------------------------------------------------------------------
function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    const solver = new Solver(puzzle);
    puzzleWorkLimit = workUnits + PER_PUZZLE_WORK;
    budgetHit = false;
    const grid = solver.solve();
    const lines: string[] = [];
    for (let r = 0; r < puzzle.height; r++) {
      let row = '';
      for (let c = 0; c < puzzle.width; c++) {
        row += grid[r * puzzle.width + c] === FILLED ? '#' : '.';
      }
      lines.push(row);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();
