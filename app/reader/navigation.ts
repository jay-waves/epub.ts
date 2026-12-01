import * as CFI from "../epub/cfi.js";
import type {
  Book,
  RelocateDetail,
  Renderer,
  ResolvedNavigationTarget,
  TocItem,
} from "../renderer/reader-view.js";
import { fractionAnchor, readingEdgeRange } from "../renderer/shared/navigation";
import { SectionIndex, TocIndex } from "./location";
import type { SectionLocation } from "./location";

type Target = string | ResolvedNavigationTarget;

type GoOptions = {
  select?: boolean;
};

const cfiFilter = (node: Node) => {
  if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT;
  const element = node as Element;
  return element.parentElement?.closest("pre")
    ? NodeFilter.FILTER_SKIP
    : NodeFilter.FILTER_ACCEPT;
};

export type Location = SectionLocation & Omit<RelocateDetail, "fraction" | "size"> & {
  cfi?: string;
  pageItem?: TocItem | null;
  tocItem?: TocItem | null;
};

/** Single owner for reader navigation, CFI conversion, and book progress. */
export class Navigation {
  readonly book: Book;
  readonly #sections: SectionIndex;
  readonly #pages: TocIndex;
  #renderer?: Renderer;
  readonly #toc: TocIndex;

  constructor(book: Book) {
    this.book = book;
    this.#sections = new SectionIndex(book.sections, 1_500, 1_600);
    const ids = book.sections.map((section) => section.id);
    const splitHref = book.splitTOCHref.bind(book);
    const getFragment = book.getTOCFragment.bind(book);
    this.#toc = new TocIndex(book.toc ?? [], ids, splitHref, getFragment);
    this.#pages = new TocIndex(book.pageList ?? [], ids, splitHref, getFragment);
  }

  attach(renderer: Renderer) {
    this.#renderer = renderer;
  }

  close() {
    this.#renderer = undefined;
  }

  cfi(index: number, range?: Range) {
    const base = this.book.sections[index].cfi;
    return range ? CFI.joinIndir(base, CFI.fromRange(range, cfiFilter)) : base;
  }

  resolve(target: Target): ResolvedNavigationTarget | undefined {
    try {
      let resolved: ResolvedNavigationTarget | undefined;
      if (typeof target === "object") resolved = target;
      else if (typeof target === "string") {
        resolved = CFI.isCFI.test(target)
          ? this.book.resolveCFI(target, cfiFilter)
          : this.book.resolveHref(target) ?? undefined;
      }
      return resolved
        && Number.isInteger(resolved.index)
        && resolved.index >= 0
        && resolved.index < this.book.sections.length
        ? resolved
        : undefined;
    } catch (error) {
      console.error(`Could not resolve target ${String(target)}`, error);
      return undefined;
    }
  }

  async go(target: Target, options: GoOptions = {}) {
    const resolved = this.resolve(target);
    if (!resolved) throw new Error(`Could not resolve target ${String(target)}`);
    await this.#getRenderer().goTo(options.select ? { ...resolved, select: true } : resolved);
    return resolved;
  }

  async goToProgress(fraction: number) {
    if (!Number.isFinite(fraction)) throw new Error(`Invalid reading progress ${String(fraction)}`);
    const [index, anchor] = this.#sections.at(Math.max(0, Math.min(1, fraction)));
    const resolved = { anchor: fractionAnchor(anchor), index };
    await this.#getRenderer().goTo(resolved);
    return resolved;
  }

  async restore(position?: { cfi?: string; fraction?: number }) {
    let lastError: unknown;
    if (position?.cfi) {
      try {
        return await this.go(position.cfi);
      } catch (error) {
        lastError = error;
      }
    }
    if (typeof position?.fraction === "number") {
      try {
        return await this.goToProgress(position.fraction);
      } catch (error) {
        lastError = error;
      }
    }
    try {
      return await this.start();
    } catch (error) {
      throw lastError ?? error;
    }
  }

  start() {
    const landmark = this.book.landmarks
      ?.find(({ type }) => type.includes("bodymatter") || type.includes("text"))
      ?.href;
    const firstLinear = this.book.sections.findIndex((section) => section.linear !== "no");
    const target = landmark && this.resolve(landmark)
      ? landmark
      : { index: Math.max(0, firstLinear) };
    return this.go(target);
  }

  prev(distance?: number) {
    return this.#getRenderer().prev(distance);
  }

  next(distance?: number) {
    return this.#getRenderer().next(distance);
  }

  prevPage() {
    const renderer = this.#getRenderer();
    return renderer.prevPage?.() ?? renderer.prev();
  }

  nextPage() {
    const renderer = this.#getRenderer();
    return renderer.nextPage?.() ?? renderer.next();
  }

  scrollBy(distance: number) {
    const renderer = this.#getRenderer();
    if (renderer.mode === "fixed") return;
    const delta = renderer.reversed ? -distance : distance;
    renderer.panBy(delta, delta);
  }

  clearSelection() {
    for (const { doc } of this.#renderer?.getContents() ?? []) {
      doc?.defaultView?.getSelection()?.removeAllRanges();
    }
  }

  location(raw: RelocateDetail): Location {
    const {
      fraction: sectionFraction,
      index,
      size: viewportFraction,
      ...relocation
    } = raw;
    const progress = this.#sections.get(index, sectionFraction, viewportFraction);
    const { range } = relocation;
    // A section-base CFI is not an exact substitute for a missing rendered
    // range. Persist the global fraction instead of manufacturing a locator
    // that would reopen at the start of the chapter.
    const cfi = range ? this.cfi(index, readingEdgeRange(range)) : undefined;
    return {
      ...relocation,
      index,
      ...progress,
      ...(cfi ? { cfi } : {}),
      pageItem: this.#pages.get(index, range),
      tocItem: this.#toc.get(index, range),
    };
  }

  fractions() {
    return [...this.#sections.fractions];
  }

  label(index: number) {
    return this.#toc.get(index)?.label ?? "";
  }

  #getRenderer() {
    if (!this.#renderer) throw new Error("Navigation is not attached to a renderer");
    return this.#renderer;
  }
}
