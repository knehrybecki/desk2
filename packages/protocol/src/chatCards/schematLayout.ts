/** Deterministic layered DAG layout for plan `schemat` cards (zero external dependencies). */
import type { SchematCard, SchematChange, SchematNode } from "./types";

export interface PositionedSchematNode {
  node: SchematNode;
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositionedSchematEdge {
  key: string;
  from: string;
  to: string;
  label: string;
  zmiana?: SchematChange;
  d: string;
  mx: number;
  my: number;
}

export interface SchematLayout {
  width: number;
  height: number;
  nodes: PositionedSchematNode[];
  edges: PositionedSchematEdge[];
}

const NODE_W = 176;
const NODE_H = 78;
const COL_GAP = 64;
const ROW_GAP = 32;
const PAD_X = 20;
const PAD_Y = 24;

export function schematEdgeKey(from: string, to: string): string {
  return `${from}->${to}`;
}

export function layoutSchemat(card: SchematCard): SchematLayout {
  const nodes = card.wezly;
  if (!nodes.length) return { width: 320, height: 120, nodes: [], edges: [] };

  const inDeg = new Map<string, number>();
  const outMap = new Map<string, string[]>();
  for (const n of nodes) {
    inDeg.set(n.id, 0);
    outMap.set(n.id, []);
  }
  for (const [from, to] of card.linie) {
    if (from === to) continue;
    outMap.get(from)?.push(to);
    inDeg.set(to, (inDeg.get(to) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      layerOf.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (!queue.length) {
    layerOf.set(nodes[0]!.id, 0);
    queue.push(nodes[0]!.id);
  }

  let guard = 0;
  const maxSteps = nodes.length * Math.max(1, card.linie.length + 1) * 2;
  while (queue.length && guard < maxSteps) {
    guard += 1;
    const id = queue.shift()!;
    const cur = layerOf.get(id) ?? 0;
    for (const next of outMap.get(id) ?? []) {
      const prev = layerOf.get(next);
      if (prev === undefined || prev < cur + 1) {
        if (cur + 1 < nodes.length) {
          layerOf.set(next, cur + 1);
          queue.push(next);
        }
      }
    }
  }

  for (const n of nodes) {
    if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
  }

  const columns = new Map<number, SchematNode[]>();
  for (const n of nodes) {
    const col = layerOf.get(n.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(n);
    columns.set(col, list);
  }

  const sortedCols = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map((c) => columns.get(c)!.length));
  const contentH = maxRows * NODE_H + (maxRows - 1) * ROW_GAP;

  const positionedNodes: PositionedSchematNode[] = [];
  const byId = new Map<string, PositionedSchematNode>();

  sortedCols.forEach((colKey, colIdx) => {
    const list = columns.get(colKey)!;
    const colH = list.length * NODE_H + (list.length - 1) * ROW_GAP;
    const startY = PAD_Y + Math.round((contentH - colH) / 2);
    list.forEach((node, rowIdx) => {
      const pn: PositionedSchematNode = {
        node,
        layer: colIdx,
        x: PAD_X + colIdx * (NODE_W + COL_GAP),
        y: startY + rowIdx * (NODE_H + ROW_GAP),
        w: NODE_W,
        h: NODE_H,
      };
      positionedNodes.push(pn);
      byId.set(node.id, pn);
    });
  });

  const positionedEdges: PositionedSchematEdge[] = [];
  for (const edge of card.linie) {
    const [from, to, rawLabel, zmiana] = edge;
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) continue;
    const label = rawLabel ?? "";
    const key = schematEdgeKey(from, to);

    let d: string;
    let mx: number;
    let my: number;

    if (Math.abs(a.x - b.x) < 20) {
      const cx = a.x + a.w / 2;
      const sy = a.y < b.y ? a.y + a.h : a.y;
      const ey = a.y < b.y ? b.y : b.y + b.h;
      d = `M ${cx} ${sy} L ${cx} ${ey}`;
      mx = cx;
      my = Math.round((sy + ey) / 2);
    } else if (a.x < b.x) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const dx = Math.max(28, Math.round((x2 - x1) / 2));
      d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      mx = Math.round((x1 + x2) / 2);
      my = Math.round((y1 + y2) / 2);
    } else {
      // Back-edge: route gently below
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y + b.h;
      const bendY = Math.max(y1, y2) + 28;
      d = `M ${x1} ${y1} C ${x1} ${bendY}, ${x2} ${bendY}, ${x2} ${y2}`;
      mx = Math.round((x1 + x2) / 2);
      my = bendY - 4;
    }

    positionedEdges.push({ key, from, to, label, ...(zmiana ? { zmiana } : {}), d, mx, my });
  }

  const width = PAD_X * 2 + sortedCols.length * NODE_W + Math.max(0, sortedCols.length - 1) * COL_GAP;
  const height = PAD_Y * 2 + contentH;
  return { width, height, nodes: positionedNodes, edges: positionedEdges };
}
