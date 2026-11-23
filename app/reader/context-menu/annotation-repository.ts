import type { ReaderAnnotation } from "../../epub/annotation";
import { normalizeAnnotation } from "../../epub/annotation";
import type { BookStorage } from "../storage";

const storageKey = (bookKey: string) => `reading-annotations:${bookKey}`;

/** Current book annotations, indexed by identity and text location. */
class AnnotationRepository {
  #pendingWrite = Promise.resolve();
  readonly #byCfi = new Map<string, ReaderAnnotation>();
  readonly #byId = new Map<string, ReaderAnnotation>();
  #storage?: BookStorage;

  all() {
    return [...this.#byId.values()].sort((a, b) =>
      (a.index ?? Infinity) - (b.index ?? Infinity)
      || (a.fraction ?? Infinity) - (b.fraction ?? Infinity)
      || a.createdAt - b.createdAt);
  }

  getByCfi(cfi: string) { return this.#byCfi.get(cfi); }

  async load(storage: BookStorage) {
    if (this.#storage === storage) return this.all();
    const stored = await storage.metadata.read<unknown[]>(storageKey(storage.key)) ?? [];
    this.#set(storage, stored);
    return this.all();
  }

  async replace(storage: BookStorage, annotations: readonly unknown[]) {
    this.#set(storage, annotations);
    await this.#persist(storage);
  }

  async put(storage: BookStorage, annotation: ReaderAnnotation) {
    if (this.#storage !== storage) await this.load(storage);
    this.#add(annotation);
    await this.#persist(storage);
  }

  async remove(storage: BookStorage, id: string) {
    if (this.#storage !== storage) await this.load(storage);
    const annotation = this.#byId.get(id);
    if (!annotation) return;
    this.#delete(annotation);
    await this.#persist(storage);
  }

  clearMemory() {
    this.#storage = undefined;
    this.#byCfi.clear();
    this.#byId.clear();
  }

  #set(storage: BookStorage, values: readonly unknown[]) {
    this.clearMemory();
    this.#storage = storage;
    for (const value of values) {
      const annotation = normalizeAnnotation(value);
      if (annotation) this.#add(annotation);
    }
  }

  #add(annotation: ReaderAnnotation) {
    // Both identities are unique, including when importing an overlay.
    const byId = this.#byId.get(annotation.id);
    const byCfi = this.#byCfi.get(annotation.value);
    if (byId) this.#delete(byId);
    if (byCfi && byCfi !== byId) this.#delete(byCfi);
    this.#byId.set(annotation.id, annotation);
    this.#byCfi.set(annotation.value, annotation);
  }

  #delete(annotation: ReaderAnnotation) {
    this.#byId.delete(annotation.id);
    this.#byCfi.delete(annotation.value);
  }

  #persist({ key, metadata }: BookStorage) {
    // Storage has no display order; sort only when a consumer requests all().
    const snapshot = [...this.#byId.values()];
    const result = this.#pendingWrite.then(
      () => metadata.write(storageKey(key), snapshot),
    );
    this.#pendingWrite = result.then(() => undefined, () => undefined);
    return result;
  }
}

export const annotationRepository = new AnnotationRepository();
