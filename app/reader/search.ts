import type { Book, DocumentAnchorResolver, OverlayDraw, ReaderView } from "../renderer";
import type { ReaderAnnotation } from "../epub/annotation";
import type { Navigation } from "./navigation";
import type { SearchState } from "./ui/model";
import { getFrameGeometry } from "../renderer/shared/flow-geometry";

const MAX_QUERY_LENGTH = 120;
const MAX_RESULTS = 200;
const SVG_NS = "http://www.w3.org/2000/svg";

function normalizeInlineText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

type Hit = {
  anchor?: DocumentAnchorResolver;
  cfi: string;
  index: number;
  key: string;
};

type SearchOptions = {
  book: Book;
  getAnnotations: () => readonly ReaderAnnotation[];
  navigation: Navigation;
  onUpdate: (state: SearchState) => void;
  run: <Result>(action: () => Promise<Result> | Result) => Promise<Result>;
  signal: AbortSignal;
  view: ReaderView;
};

const drawOutline: OverlayDraw = (rects) => {
  const group = document.createElementNS(SVG_NS, "g");
  group.setAttribute("fill", "none");
  group.setAttribute("stroke", "var(--reader-search-outline, #d97706)");
  group.setAttribute("stroke-width", "3");
  for (const { height, left, top, width } of rects) {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", String(left));
    rect.setAttribute("y", String(top));
    rect.setAttribute("height", String(height));
    rect.setAttribute("width", String(width));
    rect.setAttribute("rx", "3");
    group.append(rect);
  }
  return group;
};

const drawCurrent: OverlayDraw = (rects) => {
  const group = drawOutline(rects);
  group.setAttribute("fill", "var(--reader-search-current-fill, rgb(37 99 235 / 24%))");
  group.setAttribute("stroke", "var(--reader-search-current, #2563eb)");
  group.setAttribute("stroke-width", "3.5");
  return group;
};

export function createSearch({ book, getAnnotations, navigation, onUpdate, run, signal, view }: SearchOptions) {
  let runId = 0;
  let hits: Hit[] = [];
  let current = -1;
  let disposed = false;

  const publish = (placeholder = "Search text", visible = true) => {
    onUpdate({
      hitCount: hits.length,
      hitIndex: current,
      placeholder,
      visible,
    });
  };

  const reset = (visible: boolean) => {
    const id = ++runId;
    for (const hit of hits) view.removeDecoration(hit.index, hit.key);
    hits = [];
    current = -1;
    publish("Search text", visible);
    return id;
  };

  const paint = (hit: Hit, active: boolean) => {
    view.addDecoration(hit.index, {
      draw: active ? drawCurrent : drawOutline,
      key: hit.key,
      target: hit.anchor ?? hit.cfi,
    });
  };

  const show = async (index: number) => {
    if (!hits.length || signal.aborted || disposed) return;
    const previous = hits[current];
    current = (index + hits.length) % hits.length;
    if (previous) paint(previous, false);
    publish();
    const hit = hits[current];
    if (!hit) return;
    paint(hit, true);
    try {
      const target = hit.anchor ? { anchor: hit.anchor, index: hit.index } : hit.cfi;
      const content = view.renderer.getContents().find((item) => item.index === hit.index);
      const range = content?.doc ? resolveHitRange(hit, content.doc, navigation) : null;
      if (range && content && isVisible(range, content.doc, view.renderer)) {
        selectRange(range);
      } else if (content) {
        await navigation.go(target, { select: true });
      } else {
        await run(() => navigation.go(target, { select: true }));
      }
    } catch (error) {
      if (!signal.aborted) console.warn("Failed to navigate to search hit.", error);
    }
  };

  const showClosest = () => {
    const documents = new Map(view.renderer.getContents().map(({ index, doc }) => [index, doc]));
    if (!documents.size) return show(0);
    let mountedHit: number | undefined;
    let mountedDistance = Infinity;
    let nearbyHit = 0;
    let sectionDistance = Infinity;
    for (const [hitIndex, hit] of hits.entries()) {
      const doc = documents.get(hit.index);
      if (doc) {
        const range = resolveHitRange(hit, doc, navigation);
        const distance = range ? distanceToViewport(range, doc, view.renderer) : Infinity;
        if (mountedHit === undefined || distance < mountedDistance) {
          mountedHit = hitIndex;
          mountedDistance = distance;
        }
      } else if (mountedHit === undefined) {
        for (const index of documents.keys()) {
          const distance = Math.abs(hit.index - index);
          if (distance >= sectionDistance) continue;
          nearbyHit = hitIndex;
          sectionDistance = distance;
        }
      }
    }
    return show(mountedHit ?? nearbyHit);
  };

  const collectHighlights = async (query: string) => {
    const normalized = normalizeInlineText(query).toLocaleLowerCase();
    const id = reset(true);
    try {
      const highlights = getAnnotations();
      if (id !== runId || signal.aborted || disposed) return;
      for (const highlight of highlights) {
        if (normalized && !normalizeInlineText(highlight.text || highlight.value).toLocaleLowerCase().includes(normalized)) continue;
        const resolved = navigation.resolve(highlight.value);
        if (!resolved) continue;
        hits.push({ cfi: highlight.value, index: resolved.index, key: `search:${hits.length}` });
        if (hits.length === MAX_RESULTS) break;
      }

      for (const hit of hits) paint(hit, false);

      if (hits.length) await showClosest();
      else publish(normalized ? `No highlights for: ${query}` : "No highlights saved");
    } catch (error) {
      if (id !== runId || signal.aborted || disposed) return;
      console.error("Highlight search failed.", error);
      publish("Search failed");
    }
  };

  const collectText = async (query: string) => {
    const normalized = normalizeInlineText(query).slice(0, MAX_QUERY_LENGTH);
    const id = reset(true);
    if (!normalized) return;

    try {
      const { createTextSearch } = await import("./text-search");
      if (id !== runId || signal.aborted || disposed) return;
      const language = book.metadata?.language;
      const locale = typeof language === "string"
        ? language
        : Array.isArray(language) && typeof language[0] === "string" ? language[0] : "en";
      const { find: findText, scan } = createTextSearch(normalized, locale);
      let deadline = performance.now() + 8;
      const yieldIfNeeded = async () => {
        if (performance.now() < deadline) return;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        deadline = performance.now() + 8;
      };
      // Rendered text may differ from the source after typography enhancement.
      // Share one bounded scan across all anchors for this query/document.
      const renderedMatches = new WeakMap<Document, Range[]>();
      const matchAt = (doc: Document, occurrence: number) => {
        let ranges = renderedMatches.get(doc);
        if (!ranges) {
          ranges = [];
          for (const range of findText(doc)) {
            ranges.push(range);
            if (ranges.length === MAX_RESULTS) break;
          }
          renderedMatches.set(doc, ranges);
        }
        return ranges[occurrence]?.cloneRange() ?? null;
      };
      searchBook: for (const [index, section] of book.sections.entries()) {
        await yieldIfNeeded();
        if (id !== runId || signal.aborted || disposed) return;
        const doc = await section.createDocument();
        if (id !== runId || signal.aborted || disposed) return;

        let sectionHitIndex = 0;
        for (const range of scan(doc)) {
          if (!range) {
            await yieldIfNeeded();
            if (id !== runId || signal.aborted || disposed) return;
            continue;
          }
          if (id !== runId || signal.aborted || disposed) return;
          const cfi = navigation.cfi(index, range);
          const occurrence = sectionHitIndex++;
          const anchor: DocumentAnchorResolver = (renderedDoc) => matchAt(renderedDoc, occurrence);
          const hit = { anchor, cfi, index, key: `search:${hits.length}` };
          hits.push(hit);
          paint(hit, false);
          if (hits.length >= MAX_RESULTS) break searchBook;
        }
      }

      if (hits.length) await showClosest();
      else publish(`No results for: ${normalized}`);
    } catch (error) {
      if (id !== runId || signal.aborted || disposed) return;
      console.error("Search failed.", error);
      publish("Search failed");
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    reset(false);
  };
  signal.addEventListener("abort", dispose, { once: true });

  return {
    clear: () => reset(false),
    collect: (query: string, highlightedOnly = false) => disposed || signal.aborted
      ? Promise.resolve()
      : highlightedOnly ? collectHighlights(query) : collectText(query),
    next: () => show(current + 1),
    open: () => publish(),
    previous: () => show(current - 1),
    dispose,
  };
}

function resolveHitRange(hit: Hit, doc: Document, navigation: Navigation) {
  const anchor = hit.anchor ?? navigation.resolve(hit.cfi)?.anchor;
  if (typeof anchor !== "function") return null;
  try {
    const range = anchor(doc);
    return range instanceof (doc.defaultView?.Range ?? Range) ? range : null;
  } catch {
    return null;
  }
}

function isVisible(range: Range, doc: Document, viewport: Element) {
  return distanceToViewport(range, doc, viewport) === 0;
}

function distanceToViewport(range: Range, doc: Document, viewport: Element) {
  const frame = getFrameGeometry(doc);
  if (!frame) return Infinity;

  const { rect: frameRect, scaleX, scaleY } = frame;
  const viewportRect = viewport.getBoundingClientRect();
  return Math.min(Infinity, ...Array.from(range.getClientRects()).map((rect) => {
    const left = frameRect.left + rect.left * scaleX;
    const right = frameRect.left + rect.right * scaleX;
    const top = frameRect.top + rect.top * scaleY;
    const bottom = frameRect.top + rect.bottom * scaleY;
    const dx = right < viewportRect.left
      ? viewportRect.left - right
      : left > viewportRect.right ? left - viewportRect.right : 0;
    const dy = bottom < viewportRect.top
      ? viewportRect.top - bottom
      : top > viewportRect.bottom ? top - viewportRect.bottom : 0;
    return Math.hypot(dx, dy);
  }));
}

function selectRange(range: Range) {
  const selection = range.startContainer.ownerDocument?.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
