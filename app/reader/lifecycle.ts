import type { Book, ReaderView } from "../renderer";
import { openEpub } from "../epub/book";
import type { PlatformDocument } from "../platform/types";
import { Navigation } from "./navigation";
import { normalizePublicationCss } from "../typography";

/** All resources that belong to one document, in their ownership order. */
export class Reader {
  readonly signal: AbortSignal;
  readonly view: ReaderView;
  readonly source: PlatformDocument;
  book!: Book;
  annotatedCopy!: Awaited<ReturnType<typeof openEpub>>["annotatedCopy"];
  navigation!: Navigation;

  readonly #abort = new AbortController();
  #disposed = false;
  #opened = false;

  constructor(source: PlatformDocument, view: ReaderView) {
    this.source = source;
    this.view = view;
    this.signal = this.#abort.signal;
  }

  async open(fontsReady: Promise<void>) {
    if (this.#disposed) throw new DOMException("Reader disposed", "AbortError");
    if (this.#opened) throw new Error("Reader already opened");
    this.#opened = true;
    try {
      const { book, annotatedCopy } = await openEpub(this.source.input, normalizePublicationCss);
      if (this.#disposed) {
        await book.destroy();
        throw new DOMException("Reader disposed", "AbortError");
      }
      this.book = book;
      this.annotatedCopy = annotatedCopy;
      this.navigation = new Navigation(book);
      this.#throwIfDisposed();
      await fontsReady;
      this.#throwIfDisposed();
      await this.view.open(book, this.navigation);
      this.#throwIfDisposed();
      this.navigation.attach(this.view.renderer);
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abort.abort();
    this.navigation?.close();
    try {
      this.view.destroy();
    } finally {
      await this.book?.destroy();
    }
  }

  #throwIfDisposed() {
    if (this.#disposed) throw new DOMException("Reader disposed", "AbortError");
  }
}
