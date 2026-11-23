import {
  BlobReader,
  BlobWriter,
  TextWriter,
  ZipReader,
} from "@zip.js/zip.js";
import type { FileEntry } from "@zip.js/zip.js";
import type { Book } from "../renderer/reader-view.js";
import { startupTrace } from "../startup-trace";
import { createAnnotatedEpub, type ReaderAnnotation } from "./annotation";

async function fetchEpub(url: string) {
  startupTrace.start("epub-download", { url });
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`${response.status} ${response.statusText}`, { cause: response });
    }
    const blob = await response.blob();
    startupTrace.complete("epub-download", {
      sizeBytes: blob.size,
      status: response.status,
      url: response.url,
    });
    return blob;
  } catch (error) {
    startupTrace.fail("epub-download", error, { url });
    throw error;
  }
}

async function isZip(file: Blob) {
  const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

async function openArchive(blob: Blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    const files = new Map<string, FileEntry>();
    for (const entry of entries) if (!entry.directory) files.set(entry.filename, entry);
    return { blob, reader, entries, files, reads: new Set<Promise<unknown>>() };
  } catch (error) {
    await reader.close();
    throw error;
  }
}

async function createZipSource(blob: Blob) {
  let archive = await openArchive(blob);
  let destroyed = false;
  startupTrace.beginEpub();

  const read = async <Result>(name: string, extract: (entry: FileEntry) => Promise<Result>) => {
    const { files, reads } = archive;
    const entry = files.get(name);
    if (!entry) return null;
    startupTrace.recordEpubResource(name, entry.uncompressedSize);
    const result = extract(entry);
    reads.add(result);
    try {
      return await result;
    } finally {
      reads.delete(result);
    }
  };

  return {
    getSize: (name: string) => archive.files.get(name)?.uncompressedSize ?? 0,
    loadBlob: (name: string) => read(name, (entry) => entry.getData(new BlobWriter())),
    loadText: (name: string) => read(name, (entry) => entry.getData(new TextWriter())),
    async annotatedCopy(highlights: ReaderAnnotation[], detachFile: boolean) {
      const copy = await createAnnotatedEpub(archive.entries, highlights);
      if (detachFile && archive.blob instanceof File) {
        // The browser invalidates File snapshots when a writable replaces the source.
        const replacement = await openArchive(copy);
        if (destroyed) {
          await replacement.reader.close();
          throw new DOMException("EPUB closed", "AbortError");
        }
        const previous = archive;
        archive = replacement;
        await Promise.allSettled(previous.reads);
        await previous.reader.close();
      }
      return copy;
    },
    async destroy() {
      destroyed = true;
      await archive.reader.close();
    },
  };
}

export async function openEpub(input: Blob | string, normalizeCss: (css: string) => string) {
  const file = typeof input === "string" ? await fetchEpub(input) : input;
  if (!file.size) throw new Error("File not found");
  if (!await isZip(file)) throw new Error("File type not supported");

  const source = await createZipSource(file);
  let book: Book | undefined;
  try {
    startupTrace.start("epub-parsing");
    const { EPUB } = await import("./parser.js");
    const publication = new EPUB(source, normalizeCss);
    book = publication;
    await publication.init();
    if (!book.sections.length) {
      throw new Error("EPUB has no readable sections");
    }
    startupTrace.complete("epub-parsing");
    return { book, annotatedCopy: source.annotatedCopy };
  } catch (error) {
    startupTrace.fail("epub-parsing", error);
    if (book) await book.destroy();
    else await source.destroy();
    throw error;
  }
}
