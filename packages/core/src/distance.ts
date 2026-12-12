// Reused rows: grading scans tens of thousands of keys per guess, so avoid allocating per call.
let rowA = new Int32Array(64), rowB = new Int32Array(64), rowC = new Int32Array(64);

/**
 * Edit distance between a and b, or Infinity once it must exceed `max`.
 * With `swapsAsOne`, an adjacent transposition costs 1 (optimal string alignment);
 * otherwise it is plain Levenshtein, where a swap costs 2.
 */
export function editDistance(a: string, b: string, max: number, swapsAsOne = false): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return Infinity;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (b.length + 1 > rowA.length) {
    const n = 2 * (b.length + 1);
    rowA = new Int32Array(n); rowB = new Int32Array(n); rowC = new Int32Array(n);
  }
  let prev2 = rowC, prev = rowA, cur = rowB;
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cb = b.charCodeAt(j - 1);
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (ca === cb ? 0 : 1));
      if (swapsAsOne && i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        v = Math.min(v, prev2[j - 2]! + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return Infinity;
    const t = prev2; prev2 = prev; prev = cur; cur = t;
  }
  const d = prev[b.length]!;
  return d > max ? Infinity : d;
}
