import { platform } from "#platform";
import { READER_LATIN_FONT_FAMILY, READER_MONO_FONT_FAMILY } from "./styles/book-styles";
import { startupTrace } from "../startup-trace";

const FONT_LOAD_TIMEOUT = 2_000;
let readerFontsReady: Promise<void> | undefined;

export function getReaderFontQueries(fontSize: number) {
  return [
    `${fontSize}px "${READER_LATIN_FONT_FAMILY}"`,
    `italic ${fontSize}px "${READER_LATIN_FONT_FAMILY}"`,
    `${fontSize}px "${READER_MONO_FONT_FAMILY}"`,
  ];
}

export function preloadReaderFonts() {
  if (readerFontsReady) return readerFontsReady;

  const profile = platform.readerProfile;
  const fonts = [
    { family: READER_LATIN_FONT_FAMILY, format: profile.latinFontFormat, style: "normal", url: profile.latinFontUrl, weight: "400 800" },
    { family: READER_LATIN_FONT_FAMILY, format: profile.latinItalicFontFormat, style: "italic", url: profile.latinItalicFontUrl, weight: "400 800" },
    { family: READER_MONO_FONT_FAMILY, format: profile.monoFontFormat, style: "normal", url: profile.monoFontUrl, weight: profile.monoFontWeight },
  ];
  startupTrace.start("reader-font-loading", { fonts });
  const fontLoads = fonts.map(({ family, format, style, url, weight }) =>
    new FontFace(family, `url("${url}") format("${format}")`, { style, weight }).load(),
  );
  readerFontsReady = Promise.all(fontLoads)
    .then((loaded) => {
      loaded.forEach((font) => document.fonts.add(font));
      startupTrace.complete("reader-font-loading", {
        ...startupTrace.fontResources(fonts.map(({ url }) => url)),
      });
    })
    .catch((error) => {
      startupTrace.fail("reader-font-loading", error);
    });
  return readerFontsReady;
}

function waitAtMost(task: Promise<unknown>, timeout: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, timeout);
    task.then(
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function loadDocumentFonts(doc: Document, queries: string[]) {
  return waitAtMost(Promise.all(queries.map((query) => doc.fonts.load(query))), FONT_LOAD_TIMEOUT)
    .catch((error) => {
      console.warn("Failed to load reader document fonts.", error);
    });
}
