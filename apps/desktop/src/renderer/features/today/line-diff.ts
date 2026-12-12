export type DiffLine = { readonly kind: "same" | "add" | "del"; readonly text: string }

/** Line diff (longest common subsequence). Memory documents are small, so O(n·m) is fine. */
export const lineDiff = (before: string, after: string): Array<DiffLine> => {
  const a = before ? before.split("\n") : []
  const b = after ? after.split("\n") : []
  const lcs = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const out: Array<DiffLine> = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! })
      i++
      j++
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: "del", text: a[i++]! })
    else out.push({ kind: "add", text: b[j++]! })
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! })
  while (j < b.length) out.push({ kind: "add", text: b[j++]! })
  return out
}
