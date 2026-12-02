// Positions of source characters that grew from one UTF-16 unit to two in
// the displayed document. EPUB CFIs count units in the original text.
const expansions = new WeakMap<Node, readonly number[]>();

export function recordExpandedOffsets(node: Text, offsets: readonly number[]) {
  if (offsets.length) expansions.set(node, offsets);
}

export function sourceTextLength(node: Node) {
  return (node.nodeValue?.length ?? 0) - (expansions.get(node)?.length ?? 0);
}

export function sourceOffset(node: Node, rendered: number) {
  let offset = rendered;
  for (const index of expansions.get(node) ?? []) {
    if (index >= offset) break;
    offset--;
  }
  return offset;
}

export function renderedOffset(node: Node, source: number) {
  let offset = source;
  for (const index of expansions.get(node) ?? []) {
    if (index >= source) break;
    offset++;
  }
  return offset;
}
