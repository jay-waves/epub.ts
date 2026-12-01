import type { Book, Content } from "../reader-view.js";
import type { RendererStyles } from "../renderer";
import { getDocumentBackground, sameSectionDirection, SectionFrame, type SectionDirection, type SectionLayout } from "./section-frame";
import {
  SpineBuffer,
  type SpineBufferChange,
  type SpineBufferRequest,
  type SpineEntry,
  type SpineTrack,
} from "./spine-state";
import type { NavigationTransaction } from "./navigation";

type SpineOptions = {
  activeEntry: () => SpineEntry<SectionFrame> | undefined;
  backgroundElement: HTMLElement;
  beforeRenderDocument: (doc: Document, index: number) => Promise<void> | void;
  continuous: () => boolean;
  host: HTMLElement;
  layout: () => void;
  layoutFor: (direction: SectionDirection) => SectionLayout;
  layoutRevision: () => number;
  navigation: NavigationTransaction;
  onClear?: () => void;
  onMount?: (entry: SpineEntry<SectionFrame>) => void;
  restoreViewport: (offset: number) => void;
  scheduleRender: () => void;
  trackElement: HTMLElement;
  track: SpineTrack<SectionFrame>;
  viewportOffset: () => number;
  viewport: () => Pick<SpineBufferRequest,
    "activeIndex" | "viewportEnd" | "viewportSize" | "viewportStart">;
};

type FrameState = {
  section: Book["sections"][number];
  pinned: boolean;
  document?: Document;
  styles?: [HTMLStyleElement, HTMLStyleElement];
  layoutRevision?: number;
};

/** Shared lifecycle and virtualization for reflowable spine renderers. */
export class ReflowableSpine {
  readonly track: SpineTrack<SectionFrame>;
  readonly #buffer: SpineBuffer<SectionFrame>;
  readonly #frames = new Map<SectionFrame, FrameState>();
  readonly #events = new AbortController();
  readonly #options: SpineOptions;
  readonly #mediaQuery = matchMedia("(prefers-color-scheme: dark)");
  #book?: Book;
  #cacheFrame?: number;
  #currentView?: SectionFrame;
  #loading = false;
  #cacheRequested = false;
  #openingEnd = 0;
  #styles?: RendererStyles;

  constructor(options: SpineOptions) {
    this.#options = options;
    this.track = options.track;
    this.#mediaQuery.addEventListener("change", () => this.#updateBackground(), {
      signal: this.#events.signal,
    });
    this.#buffer = new SpineBuffer({
      create: (index, signal) => this.#create(index, signal),
      destroy: (_, view) => this.#destroy(view),
      getExtent: view => view.extent,
    });
  }

  open(book: Book) {
    this.#book = book;
    const tocTargets = (book.toc ?? []).flatMap(({ href }) => {
      if (!href) return [];
      try {
        const index = book.resolveHref(href)?.index;
        return index !== undefined && Number.isInteger(index)
          && index > 0 && index < book.sections.length
          ? [index] : [];
      } catch {
        return [];
      }
    });
    this.#openingEnd = Math.min(...tocTargets, book.sections.length);
  }

  get entries() { return this.#buffer.entries; }
  get first() { return this.#buffer.first; }
  get last() { return this.#buffer.last; }
  get contentExtent() { return this.track.contentExtent; }
  get currentView() { return this.#currentView ?? null; }
  get physicalExtent() { return this.track.physicalExtent; }

  findAt(offset: number) { return this.#buffer.findAt(offset); }
  contains(index: number) {
    return Number.isInteger(index) && index >= 0 && index < (this.#book?.sections.length ?? 0);
  }
  entryForView(view: SectionFrame | null | undefined = this.#currentView) {
    return this.entries.find(entry => entry.view === view);
  }
  showNavigationCue(target: Element | Range | undefined) {
    if (!target) return;
    const doc = "startContainer" in target
      ? target.startContainer.ownerDocument
      : target.ownerDocument;
    this.entries.find(({ view }) => view.document === doc)?.view.showNavigationCue(target);
  }
  adjacent(from: number, direction: -1 | 1) {
    const sections = this.#book?.sections;
    if (!sections) return;
    for (let index = from + direction;
      index >= 0 && index < sections.length;
      index += direction) {
      if (index < this.#openingEnd || sections[index]?.linear !== "no") return index;
    }
  }
  nextOutsideWindow(direction: -1 | 1) {
    const edge = direction < 0 ? this.first : this.last;
    return edge && this.adjacent(edge.index, direction);
  }
  entryOffset(entry: SpineEntry<SectionFrame> | undefined) {
    return this.track.entryOffset(entry);
  }
  viewportRange(start: number, end: number) {
    return this.track.viewportRange(start, end);
  }

  layout() {
    return this.track.layout(this.entries);
  }

  commit(change: SpineBufferChange<SectionFrame>, activeEntry = this.#options.activeEntry()) {
    const oldOffset = activeEntry ? this.entryOffset(activeEntry) : 0;
    const viewportOffset = activeEntry ? this.#options.viewportOffset() : 0;
    const applied = this.#buffer.commit(change);
    for (const entry of applied.added) {
      if (this.#frames.get(entry.view)?.layoutRevision !== this.#options.layoutRevision()) {
        entry.view.render(this.#options.layoutFor(entry.view.direction), false);
        entry.extent = Math.max(1, entry.view.extent);
      }
    }
    if (!applied.added.length && !applied.removed.length) return applied;

    if (this.#options.continuous()) {
      this.track.updateForChange?.(applied, activeEntry?.index);
      this.#options.layout();
      if (activeEntry) {
        this.#options.restoreViewport(
          viewportOffset + this.entryOffset(activeEntry) - oldOffset,
        );
      }
    }
    for (const entry of applied.added) this.#initialize(entry);
    this.#buffer.dispose(applied.removed);
    return applied;
  }

  async prepare(index: number, revision: number) {
    let entry = this.#buffer.find(index);
    if (!entry) {
      const adjacentToWindow = this.#options.continuous() && this.entries.some(candidate =>
        this.adjacent(candidate.index, -1) === index
        || this.adjacent(candidate.index, 1) === index);
      const prepared = await this.#buffer.prepare(index);
      if (revision !== this.#options.navigation.revision) {
        this.#buffer.discard(prepared);
        return;
      }
      if (!adjacentToWindow) this.#clear(prepared);
      this.commit(this.#buffer.changeFor([prepared]));
      entry = this.#buffer.find(index);
    }
    if (!entry) throw new DOMException("Stale spine entry", "AbortError");
    return entry;
  }

  activate(entry: SpineEntry<SectionFrame>) {
    if (!this.entries.includes(entry)) throw new DOMException("Stale spine entry", "AbortError");
    this.#currentView = entry.view;
    this.#updateBackground();
  }

  removeOtherThanCurrent() {
    return this.#buffer.removeWhere(entry => entry.view !== this.#currentView);
  }

  scheduleCache() {
    if (this.#events.signal.aborted || !this.#options.continuous()
      || this.#cacheFrame !== undefined) return;
    if (this.#loading) {
      this.#cacheRequested = true;
      return;
    }
    this.#cacheFrame = requestAnimationFrame(() => {
      this.#cacheFrame = requestAnimationFrame(() => {
        this.#cacheFrame = undefined;
        void this.#cacheAdjacent().catch(error => {
          if (error?.name !== "AbortError") {
            console.warn("Failed to cache adjacent reader sections.", error);
          }
        });
      });
    });
  }

  async #cacheAdjacent() {
    if (this.#events.signal.aborted || !this.#options.continuous()) return;
    const revision = this.#options.layoutRevision;
    const layoutRevision = revision();
    this.#loading = true;
    try {
      const viewport = this.#options.viewport();
      const current = this.#currentView;
      if (!current) return;
      const change = await this.#buffer.reconcile({
        ...viewport,
        adjacent: (index, direction) => this.adjacent(index, direction),
        canJoin: view => sameSectionDirection(current.direction, view.direction),
      });
      if (this.#events.signal.aborted) return;
      if (layoutRevision !== revision()) {
        this.scheduleCache();
        return;
      }
      const committed = await this.#options.navigation.enqueue(() => {
        if (this.#events.signal.aborted || layoutRevision !== revision()) return false;
        // Loading can outlive a user scroll or an in-window navigation.
        // Membership revisions alone cannot detect that the eviction plan is stale.
        const latest = this.#options.viewport();
        if (latest.activeIndex !== viewport.activeIndex
          || latest.viewportStart !== viewport.viewportStart
          || latest.viewportEnd !== viewport.viewportEnd
          || latest.viewportSize !== viewport.viewportSize) return false;
        this.commit(change);
        return true;
      });
      if (!committed || change.needsMore) this.scheduleCache();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") this.scheduleCache();
      else throw error;
    } finally {
      this.#loading = false;
      if (this.#cacheRequested) {
        this.#cacheRequested = false;
        this.scheduleCache();
      }
    }
  }

  setStyles(styles: RendererStyles, { reflow = true }: { reflow?: boolean } = {}) {
    this.#styles = styles;
    const docs: Document[] = [];
    for (const state of this.#frames.values()) {
      if (state.document && state.styles) {
        this.#applyStyles(state.styles, styles);
        docs.push(state.document);
      }
    }
    if (!docs.length) return docs;
    requestAnimationFrame(() => this.#updateBackground());
    if (reflow) Promise.all(docs.map(doc => doc.fonts.ready)).then(this.#options.scheduleRender);
    return docs;
  }

  getContents(): Content[] {
    return this.entries.map(({ index, view }) => ({
      index,
      overlay: view.overlay,
      doc: view.document,
    }));
  }

  #clear(keep?: SpineEntry<SectionFrame>) {
    if (this.#cacheFrame !== undefined) cancelAnimationFrame(this.#cacheFrame);
    this.#cacheFrame = undefined;
    this.#buffer.clear(keep);
    this.track.reset();
    this.#options.onClear?.();
  }

  destroy() {
    this.#events.abort();
    this.#clear();
    this.#book = undefined;
    this.#openingEnd = 0;
  }

  async #create(index: number, signal: AbortSignal) {
    const section = this.#book?.sections[index];
    if (!section) throw new RangeError(`Missing spine section ${index}`);
    let view!: SectionFrame;
    view = new SectionFrame({
      onExpand: () => {
        if (this.entries.some(entry => entry.view === view)) this.#options.scheduleRender();
      },
    });
    const state: FrameState = { section, pinned: false };
    this.#frames.set(view, state);
    this.#options.trackElement.append(view.element);
    const abort = () => this.#destroy(view);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const source = await section.load();
      if (!source) throw new Error(`Failed to load spine section ${index}`);
      if (signal.aborted) {
        // The source acquired a pin after the pending frame was destroyed.
        section.unload();
        signal.throwIfAborted();
      }
      state.pinned = true;
      await view.load(source, async doc => {
        state.document = doc;
        if (doc.head) {
          const beforeStyle = doc.createElement("style");
          doc.head.prepend(beforeStyle);
          const style = doc.createElement("style");
          style.dataset.readerBookStyles = "";
          doc.head.append(style);
          state.styles = [beforeStyle, style];
          if (this.#styles) this.#applyStyles(state.styles, this.#styles);
        }
        await this.#options.beforeRenderDocument(doc, index);
      }, direction => {
        state.layoutRevision = this.#options.layoutRevision();
        return this.#options.layoutFor(direction);
      });
    } catch (error) {
      this.#destroy(view);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
    return view;
  }

  #initialize(entry: SpineEntry<SectionFrame>) {
    const { index, view } = entry;
    this.#options.onMount?.(entry);
    if (!this.#options.continuous()) view.element.style.position = "relative";
    view.element.style.removeProperty("visibility");
    this.#options.host.dispatchEvent(new CustomEvent("section-load", {
      detail: { doc: view.document, index },
    }));
    this.#options.host.dispatchEvent(new CustomEvent("request-overlay", {
      detail: {
        doc: view.document,
        index,
        attach: (overlay: SectionFrame["overlay"]) => view.overlay = overlay,
      },
    }));
  }

  #destroy(view: SectionFrame) {
    const state = this.#frames.get(view);
    if (!state) return;
    this.#frames.delete(view);
    const doc = state.document;
    if (doc) this.#options.host.dispatchEvent(new CustomEvent("section-unload", { detail: { doc } }));
    if (this.#currentView === view) this.#currentView = undefined;
    view.destroy();
    view.element.remove();
    if (state.pinned) state.section.unload();
  }

  #applyStyles([beforeStyle, style]: NonNullable<FrameState["styles"]>, [before, main]: RendererStyles) {
    if (beforeStyle.textContent !== before) beforeStyle.textContent = before;
    if (style.textContent !== main) style.textContent = main;
    return true;
  }

  #updateBackground() {
    const view = this.#currentView;
    if (view) this.#options.backgroundElement.style.background = getDocumentBackground(view.document);
  }
}
