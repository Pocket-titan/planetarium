/** Lower-case, strip diacritics, and collapse punctuation to single spaces: "C/2020 F3" → "c 2020 f3". */
export function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Optimal-string-alignment edit distance with an early exit above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2.splice(0, prev2.length, ...prev);
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Score how well a normalized query matches a normalized name; 0 = no match, higher = better.
 * Tiers: exact (100) > prefix (90…) > word prefix (80) > substring (60) > ignoring spaces (55)
 * > [fuzzy only] typo-tolerant word match (40…) > in-order subsequence (20…).
 */
export function matchScore(q: string, name: string, fuzzy: boolean): number {
  if (!q || !name) return 0;
  if (name === q) return 100;
  if (name.startsWith(q)) return 90 - Math.min(8, (name.length - q.length) / 4);
  if (name.includes(` ${q}`)) return 80 - Math.min(8, (name.length - q.length) / 6);
  if (name.includes(q)) return 60;
  const qc = q.replace(/ /g, '');
  if (qc.length >= 3 && name.replace(/ /g, '').includes(qc)) return 55;
  if (!fuzzy) return 0;
  if (q.length >= 4) {
    const max = q.length >= 7 ? 2 : 1;
    let best = max + 1;
    for (const word of [name, ...name.split(' ')]) {
      best = Math.min(best, editDistance(q, word.slice(0, q.length + max), max), editDistance(q, word, max));
      if (best === 0) break;
    }
    if (best <= max) return 45 - 5 * best;
  }
  // In-order subsequence ("jup" → "jupiter", "nhzns" → "new horizons"), penalised by gaps.
  let gaps = 0;
  let j = 0;
  for (let i = 0; i < name.length && j < qc.length; i++) {
    if (name[i] === qc[j]) j++;
    else if (j > 0 && name[i] !== ' ') gaps++;
  }
  if (j === qc.length && qc.length >= 3) return Math.max(5, 25 - gaps);
  return 0;
}
