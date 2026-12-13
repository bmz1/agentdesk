import type { ProjectGraph, ResearchItem } from "@agentdesk/contracts"

export const cardWidth = 222
export const cardHeight = 112
const strideX = cardWidth + 60
const strideY = cardHeight + 18

// Rank by longest prerequisite path. Each item occupies one slot even when it has multiple parents.
export function layout(graph: ProjectGraph, findings: readonly ResearchItem[]) {
  const items = [...graph.nodes, ...findings]
  const goal = graph.nodes.find((n) => n.kind === "goal")
  const edges: Array<{ from: string; to: string; label: string }> = graph.edges.map((e) => ({
    from: ["depends_on", "forked_from"].includes(e.relation) ? e.toNodeId : e.fromNodeId,
    to: ["depends_on", "forked_from"].includes(e.relation) ? e.fromNodeId : e.toNodeId,
    label: e.relation
  }))
  for (const r of findings) {
    const from = r.nodeId ?? goal?.id
    if (from) edges.push({ from, to: r.id, label: "evidence" })
  }
  const degree = new Map(items.map((n) => [n.id, 0]))
  const children = new Map<string, string[]>()
  for (const e of edges) {
    if (!degree.has(e.from) || !degree.has(e.to)) continue
    degree.set(e.to, degree.get(e.to)! + 1)
    const group = children.get(e.from) ?? []
    group.push(e.to)
    children.set(e.from, group)
  }
  const queue = items.filter((n) => !degree.get(n.id)).map((n) => n.id)
  const rank = new Map<string, number>()
  for (const id of queue) {
    for (const child of children.get(id) ?? []) {
      rank.set(child, Math.max(rank.get(child) ?? 0, (rank.get(id) ?? 0) + 1))
      degree.set(child, degree.get(child)! - 1)
      if (degree.get(child) === 0) queue.push(child)
    }
  }
  const columns: (typeof items)[] = []
  for (const item of items) (columns[rank.get(item.id) ?? 0] ??= []).push(item)
  const rows = Math.max(1, ...columns.map((col) => col.length))
  const cards = columns.flatMap((col, x) =>
    col.map((item, y) => ({ item, x: 32 + x * strideX, y: 28 + ((rows - col.length) / 2 + y) * strideY }))
  )
  const byId = new Map(cards.map((c) => [c.item.id, c]))
  const paths = edges.flatMap((e) => {
    const a = byId.get(e.from),
      b = byId.get(e.to)
    if (!a || !b) return []
    const x = a.x + cardWidth,
      y = a.y + cardHeight / 2,
      end = b.y + cardHeight / 2
    return [{ ...e, d: "M" + x + "," + y + " C" + (x + 36) + "," + y + " " + (b.x - 36) + "," + end + " " + b.x + "," + end }]
  })
  return { cards, paths, width: columns.length * strideX + 4, height: rows * strideY + 38 }
}

// Horizontal moves choose the nearest row in the adjacent column.
export function neighbor(cards: ReturnType<typeof layout>["cards"], index: number, key: string, stacked: boolean) {
  if (key === "Home") return 0
  if (key === "End") return cards.length - 1
  const origin = cards[index]!
  const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1
  if (stacked) return index + step
  if (key === "ArrowUp" || key === "ArrowDown") return cards[index + step]?.x === origin.x ? index + step : index
  let nearest = index
  let distance = Infinity
  cards.forEach(({ x, y }, i) => {
    if (x !== origin.x + step * strideX || Math.abs(y - origin.y) >= distance) return
    nearest = i
    distance = Math.abs(y - origin.y)
  })
  return nearest
}
