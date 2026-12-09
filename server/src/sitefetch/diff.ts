// A line diff for robots.txt versions (07 §2.3: the detected change shows
// the lines added and removed, numbered as in their own file). Longest
// common subsequence over lines; files over 2,000 lines are shown as
// replaced whole rather than diffed.

export type DiffLine = { op: "+" | "-"; line: number; text: string };

const MAX_LINES = 2_000;

export function diffLines(before: string[], after: string[]): DiffLine[] {
  if (before.length > MAX_LINES || after.length > MAX_LINES) {
    return [...before.map((text, i) => ({ op: "-" as const, line: i + 1, text })), ...after.map((text, i) => ({ op: "+" as const, line: i + 1, text }))];
  }
  const n = before.length;
  const m = after.length;
  // lcs[i][j]: the common subsequence length of before[i..] and after[j..].
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = before[i] === after[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      // On a tie the removal comes first: "- old, + new" reads best.
      out.push({ op: "-", line: i + 1, text: before[i]! });
      i++;
    } else {
      out.push({ op: "+", line: j + 1, text: after[j]! });
      j++;
    }
  }
  return out;
}
