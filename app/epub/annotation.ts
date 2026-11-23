import {
  BlobReader,
  BlobWriter,
  TextReader,
  ZipWriter,
} from "@zip.js/zip.js";
import type { Book } from "../renderer";
import type { Entry } from "@zip.js/zip.js";

export type ReaderAnnotation = {
  id: string;
  value: string;
  color: string;
  text?: string;
  note?: string;
  index?: number;
  fraction?: number;
  createdAt: number;
  updatedAt: number;
};

const EPUB_MIME_TYPE = "application/epub+zip";
const EPUB_MIMETYPE_ENTRY = "mimetype";
const OVERLAY_ENTRY = "META-INF/epub-viewer-annotations.json";

type OverlayFile = {
  createdAt?: string;
  generator: "epub-viewer-extension";
  // Keep the established wire name for compatibility with existing EPUBs.
  highlights: ReaderAnnotation[];
  updatedAt: string;
  version: 1;
};

function createOverlayFile(highlights: ReaderAnnotation[]): OverlayFile {
  const now = new Date().toISOString();
  return {
    createdAt: now,
    generator: "epub-viewer-extension",
    highlights,
    updatedAt: now,
    version: 1,
  };
}

function parseOverlayFile(value: string): ReaderAnnotation[] {
  const parsed = JSON.parse(value) as Partial<OverlayFile>;
  if (!Array.isArray(parsed.highlights)) return [];
  return parsed.highlights.flatMap((value) => {
    const annotation = normalizeAnnotation(value);
    return annotation ? [annotation] : [];
  });
}

export function normalizeAnnotation(value: unknown): ReaderAnnotation | null {
  if (!value || typeof value !== "object") return null;
  const annotation = value as Partial<ReaderAnnotation>;
  const finiteNumber = (candidate: unknown) =>
    typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
  const createdAt = finiteNumber(annotation.createdAt);
  if (typeof annotation.value !== "string"
    || typeof annotation.color !== "string"
    || createdAt === undefined) return null;
  const index = finiteNumber(annotation.index);
  const fraction = finiteNumber(annotation.fraction);
  return {
    value: annotation.value,
    color: annotation.color,
    ...(typeof annotation.text === "string" ? { text: annotation.text } : {}),
    ...(typeof annotation.note === "string" ? { note: annotation.note } : {}),
    id: typeof annotation.id === "string" && annotation.id
      ? annotation.id : `legacy:${createdAt}:${annotation.value}`,
    createdAt,
    ...(index === undefined ? {} : { index }),
    ...(fraction === undefined ? {} : { fraction }),
    updatedAt: finiteNumber(annotation.updatedAt) ?? createdAt,
  };
}

export async function readEmbeddedAnnotations(book: Book) {
  const text = await book.loadText(OVERLAY_ENTRY);
  return text == null ? null : parseOverlayFile(text);
}

export async function createAnnotatedEpub(entries: readonly Entry[], highlights: ReaderAnnotation[]) {
  const writer = new ZipWriter(new BlobWriter(EPUB_MIME_TYPE), { useWebWorkers: false });
  await writer.add(EPUB_MIMETYPE_ENTRY, new TextReader(EPUB_MIME_TYPE), {
    level: 0, dataDescriptor: false, extendedTimestamp: false,
  });

  for (const entry of entries) {
    if (entry.filename === EPUB_MIMETYPE_ENTRY || entry.filename === OVERLAY_ENTRY) continue;
    if (entry.directory) {
      await writer.add(entry.filename, undefined, { directory: true });
      continue;
    }
    if (entry.encrypted) throw new Error("Cannot save an EPUB with ZIP-encrypted entries.");
    const blob = await entry.getData(new BlobWriter(), { passThrough: true });
    await writer.add(entry.filename, new BlobReader(blob), {
      passThrough: true,
      compressionMethod: entry.compressionMethod,
      uncompressedSize: entry.uncompressedSize,
      crc32: entry.crc32,
      lastModDate: entry.lastModDate,
    });
  }

  await writer.add(OVERLAY_ENTRY, new TextReader(`${JSON.stringify(createOverlayFile(highlights), null, 2)}\n`));
  return writer.close();
}
