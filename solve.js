// diff-speed: a fast drop-in for makefun-diff 1.0.0.
//
// The same patch, the same rule, computed faster:
//  - every line is interned to a small integer id once, so the search compares integers, not strings;
//  - Myers's search keeps the furthest points of every edit depth in one reusable flat buffer
//    (no path objects, no per-step allocation) and the path is rebuilt afterwards by re-applying
//    the search's own tie-break;
//  - the patch is built from the rebuilt edit script exactly as makefun-diff builds it.
//
// The rule, as makefun-diff 1.0.0 states it: a text is cut after every "\n" (the only separator; "\r" is
// part of its line), a last line with no "\n" is a line too, and two lines are equal only when they are the
// same code units, newline or its absence included. The common prefix is kept, then the common suffix of
// what is left; between them Myers's greedy search from the first lines keeps on each diagonal the path
// reaching furthest into the old text and, when a deletion and an insertion reach the same point, the
// deletion's, never moves past either text's end, prunes no edge diagonal, and follows every run of equal
// lines as far as it goes; the first path to reach both ends is the script.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// One reusable buffer for Myers's V rows, grown as needed and shared across cases (run() is
// sequential, so no case reads another's rows). Row d starts at offset d * d and holds 2d + 1
// entries; an entry is the old lines consumed (x) on that diagonal, or -1 where no path reached
// it. Reusing one buffer keeps the search from allocating (and the collector from freeing) tens
// of megabytes of V rows on every case.
let vbuf = new Int32Array(1 << 20);
function ensureV(cap) {
  if (vbuf.length >= cap) return;
  let ncap = vbuf.length;
  while (ncap < cap) ncap *= 2;
  const nb = new Int32Array(ncap);
  nb.set(vbuf);
  vbuf = nb;
}

/**
 * Myers's search over the middle ranges [a0, a0 + N) and [b0, b0 + M) of the interned id arrays.
 * Returns the edit distance D; the V rows stay in vbuf for backtrack(). The tie-break is
 * makefun-diff's: the candidate further into the old text, the deletion when both reach the same
 * point; a move past the end of either text is no candidate.
 */
function myersSearch(a, b, a0, b0, N, M) {
  // d = 0: the initial run of equal lines from (0, 0).
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[a0 + x] === b[b0 + y]) {
    x++;
    y++;
  }
  vbuf[0] = x;
  if (x === N && y === M) return 0;
  const kFinal = N - M;
  for (let d = 1; d <= N + M; d++) {
    const base = d * d;
    const prevBase = (d - 1) * (d - 1);
    ensureV(base + 2 * d + 1);
    vbuf.fill(-1, base, base + 2 * d + 1);
    // k runs -d..d in steps of 2; ki = k + d is the row index. The deletion reads the previous
    // row at k + d - 2 and the insertion at k + d; both are in range except at the edges: the
    // deletion has no source at k = -d and the insertion none at k = d.
    for (let k = -d, ki = 0; k <= d; k += 2, ki += 2) {
      const delV = k === -d ? -1 : vbuf[prevBase + k + d - 2];
      const insV = k === d ? -1 : vbuf[prevBase + k + d];
      const canRemove = delV >= 0 && delV < N;
      const canAdd = insV >= 0 && insV - k <= M;
      if (!canRemove && !canAdd) continue;
      let nx;
      if (canRemove && (!canAdd || delV + 1 >= insV)) nx = delV + 1;
      else nx = insV;
      // The snake: ny = nx - k. Only when the first pair matches is there anything to follow.
      const ny = nx - k;
      if (nx < N && ny < M && a[a0 + nx] === b[b0 + ny]) {
        const lim = N < M + k ? N : M + k;
        const bb = b0 - k;
        nx++;
        while (nx < lim && a[a0 + nx] === b[bb + nx]) nx++;
      }
      vbuf[base + ki] = nx;
      if (k === kFinal && nx === N) return d;
    }
  }
  throw new Error('diff-speed: the search ended without reaching both ends');
}

/**
 * The edit script of the middle ranges, as one op per line (KEEP, DELETE, INSERT), in forward order.
 * Walks back from (N, M) re-applying the search's own choice at each depth, so the path rebuilt is
 * the one the search found first.
 */
function backtrack(D, N, M) {
  const ops = [];
  let x = N;
  let y = M;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const prevBase = (d - 1) * (d - 1);
    const delV = k === -d ? -1 : vbuf[prevBase + k + d - 2];
    const insV = k === d ? -1 : vbuf[prevBase + k + d];
    const canRemove = delV >= 0 && delV < N;
    const canAdd = insV >= 0 && insV - k <= M;
    const isDel = canRemove && (!canAdd || delV + 1 >= insV);
    let px;
    let py;
    if (isDel) {
      px = delV + 1;
      py = delV - (k - 1);
    } else {
      px = insV;
      py = insV - k;
    }
    const snakeLen = x - px;
    for (let i = 0; i < snakeLen; i++) ops.push(KEEP);
    ops.push(isDel ? DELETE : INSERT);
    if (isDel) {
      x = delV;
      y = delV - (k - 1);
    } else {
      x = insV;
      y = insV - (k + 1);
    }
  }
  for (let i = 0; i < x; i++) ops.push(KEEP);
  ops.reverse();
  return ops;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Tokenize and intern: one id per distinct line. Lines that end with "\n" share one map; a last
  // line with no "\n" goes in a second map, so it never equals the same words with a newline.
  const map = new Map();
  const bareMap = new Map();
  let next = 0;
  const tok = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const n = last + (parts[last] !== '' ? 1 : 0);
    const ids = new Int32Array(n);
    for (let i = 0; i < last; i++) {
      const s = parts[i];
      let id = map.get(s);
      if (id === undefined) {
        id = next++;
        map.set(s, id);
      }
      ids[i] = id;
    }
    if (parts[last] !== '') {
      const s = parts[last];
      let id = bareMap.get(s);
      if (id === undefined) {
        id = next++;
        bareMap.set(s, id);
      }
      ids[last] = id;
    }
    return { parts, ids, n, bare: parts[last] !== '' };
  };
  const A = tok(oldText);
  const B = tok(newText);
  const n = A.n;
  const m = B.n;
  const a = A.ids;
  const b = B.ids;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;

  // The middle's edit script, one op per line.
  let ops;
  if (N === 0 && M === 0) ops = [];
  else if (N === 0) ops = new Array(M).fill(INSERT);
  else if (M === 0) ops = new Array(N).fill(DELETE);
  else {
    const D = myersSearch(a, b, prefix, prefix, N, M);
    ops = backtrack(D, N, M);
  }

  // The runs: the prefix kept, the middle's ops coalesced, the suffix kept.
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun[0] === op) lastRun[1]++;
    else runs.push([op, 1]);
  }
  if (suffix > 0) {
    const lastRun = runs[runs.length - 1];
    if (lastRun !== undefined && lastRun[0] === KEEP) lastRun[1] += suffix;
    else runs.push([KEEP, suffix]);
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o
  // and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let r = 0; r < runs.length; r++) {
    const kind = runs[r][0];
    const count = runs[r][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // The patch.
  const aParts = A.parts;
  const bParts = B.parts;
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  // A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when
  // the line ends its text with no newline.
  const pushLine = (op, parts, i, isBare) => {
    out.push(op, parts[i], '\n');
    if (isBare) out.push('%\n');
  };
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const lastC = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (lastC.o + lastC.dels));
    const oldEnd = lastC.o + lastC.dels + after;
    const newEnd = lastC.p + lastC.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) pushLine('=', aParts, at, at === n - 1 && A.bare);
      for (let i = 0; i < c.dels; i++) pushLine('-', aParts, c.o + i, c.o + i === n - 1 && A.bare);
      for (let i = 0; i < c.ins; i++) pushLine('+', bParts, c.p + i, c.p + i === m - 1 && B.bare);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine('=', aParts, at, at === n - 1 && A.bare);
  }
  return out.join('');
}
