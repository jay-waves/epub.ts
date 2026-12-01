import { loadDocumentFonts } from "./fonts";
import { getReaderFontFamily } from "./font-family";
import { applyMathSubscriptFont, applyNativeMathBold, applyNativeMathItalics, compactMathFences, expandNativeMathFences, normalizeFractionRules, normalizeMathTextSpacing, normalizeTextSubscripts, prepareMathRenderer, renderMathDocument } from "./enhancers/math";
import { applyNativeMathSpacing } from "./enhancers/math-spacing";
import { preservePublisherFontScale } from "./enhancers/font-scaling";
import { prepareImages } from "./enhancers/images";
import { getEpubType, markReaderSemantics } from "./enhancers/semantics";
import { enhanceTypography, getElementLanguage } from "./enhancers/typography";
import { enhanceTables } from "./enhancers/tables";

export { clearMathCache } from "./enhancers/math";
export { normalizePublicationCss } from "./normalization";

function normalizeInlineText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export async function prepareTypography(doc: Document, options: {
  fontQueries: string[];
  language?: string | string[];
  mathRenderer?: "native" | "mathjax";
  paginated: boolean;
  reflowable: boolean;
  signal: AbortSignal;
}) {
  if (options.signal.aborted) return;

  applyDocumentLanguage(doc, options.language);

  if (!options.reflowable || !doc.body) return;

  const hasMath = Boolean(doc.querySelector("math"));
  if (hasMath) {
    normalizeTextSubscripts(doc);
    normalizeMathTextSpacing(doc);
  }
  const queries = hasMath
    ? [...options.fontQueries, '1em "New Computer Modern Math EPUB"']
    : options.fontQueries;
  const fontsReady = loadDocumentFonts(doc, queries);
  const mathReady = options.mathRenderer === "mathjax" && doc.querySelector('math[display="block" i]')
    ? prepareMathRenderer()
    : null;
  const codeBlocks = doc.querySelectorAll<HTMLElement>("pre");
  const highlighting = codeBlocks.length
    ? import("./enhancers/highlighter").then(async ({ highlightReaderCodeBlocks }) => {
      await fontsReady;
      highlightReaderCodeBlocks(codeBlocks, options.signal);
    }).catch((error) => {
      console.warn("Failed to load syntax highlighting; keeping the original code blocks.", error);
    })
    : null;

  mapInlinePublisherFontFamilies(doc);
  markReaderSemantics(doc);
  preservePublisherFontScale(doc);
  enhanceTypography(doc);
  enhanceTables(doc, options.paginated, options.signal);
  labelFootnotes(doc);
  prepareImages(doc, options.signal);
  for (const block of codeBlocks) trimTrailingWhitespace(block);

  await fontsReady;
  if (options.signal.aborted) return;

  await Promise.all([
    mathReady && renderMathDocument(doc, options.signal, mathReady),
    highlighting,
  ]);
  if (hasMath && !options.signal.aborted) {
    normalizeFractionRules(doc);
    expandNativeMathFences(doc);
    compactMathFences(doc);
    applyNativeMathBold(doc);
    applyNativeMathItalics(doc);
    applyMathSubscriptFont(doc);
    applyNativeMathSpacing(doc);
  }
}

function applyDocumentLanguage(doc: Document, language?: string | string[]) {
  const root = doc.documentElement;
  const declared = getElementLanguage(root);
  const requested = declared || language;
  if (!requested) return;

  try {
    const canonical = Intl.getCanonicalLocales(requested)[0];
    if (!canonical) return;
    const locale = new Intl.Locale(canonical);
    if (!declared) root.setAttribute("lang", canonical);
    if (!["zh", "ja", "ko"].includes(locale.language)) {
      const { direction } = (locale as Intl.Locale & {
        getTextInfo(): { direction: "ltr" | "rtl" };
      }).getTextInfo();
      if (!root.hasAttribute("dir")) root.setAttribute("dir", direction);
    }
  } catch (error) {
    console.warn("Could not apply the publication language.", error);
  }
}

function mapInlinePublisherFontFamilies(doc: Document) {
  for (const element of doc.body.querySelectorAll<HTMLElement>("[style]")) {
    const family = getReaderFontFamily(element.style.fontFamily);
    if (family) element.style.setProperty("font-family", family, "important");
  }
  for (const element of doc.body.querySelectorAll<HTMLElement>("font[face]")) {
    const family = getReaderFontFamily(element.getAttribute("face") ?? "");
    if (!family) continue;
    element.removeAttribute("face");
    element.style.setProperty("font-family", family, "important");
  }
}

function trimTrailingWhitespace(block: HTMLElement) {
  const target = block.childElementCount === 1 && block.firstElementChild?.localName === "code"
    ? block.firstElementChild as HTMLElement
    : block;

  while (target.lastChild?.nodeType === Node.TEXT_NODE) {
    const lastTextNode = target.lastChild as Text;
    const trimmedValue = lastTextNode.data.replace(/(?:\r?\n[^\S\r\n]*)+$/u, "");
    if (trimmedValue.trim()) {
      if (trimmedValue !== lastTextNode.data) lastTextNode.data = trimmedValue;
      break;
    }
    target.removeChild(lastTextNode);
  }
}

function isNoteref(anchor: HTMLAnchorElement) {
  return getEpubType(anchor).split(/\s+/).includes("noteref")
    || anchor.getAttribute("role")?.split(/\s+/).includes("doc-noteref")
    || false;
}

function normalizeFootnoteLabel(value: string | undefined, fallbackIndex: number) {
  const marker = value ? normalizeInlineText(value).match(/^\[?(\d+)\]?/)?.[1] : undefined;
  return `[${marker || fallbackIndex}]`;
}

function setFootnoteTargetMetadata(element: HTMLElement, label: string) {
  const labelNumber = label.match(/\d+/u)?.[0];
  const leadingNumber = normalizeInlineText(element.textContent ?? "")
    .match(/^[[(]?\s*(\d+)\s*[\])]?/u)?.[1];
  element.dataset.readerFootnoteTarget = "true";
  element.dataset.footnoteLabel = label;
  element.toggleAttribute("data-reader-footnote-generated-label", leadingNumber !== labelNumber);
}

function labelFootnotes(doc: Document) {
  const labelsByTargetId = new Map<string, string>();
  Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(isNoteref).forEach((anchor, index) => {
    if (anchor.querySelector("img.epub-footnote, img[alt]")) {
      anchor.dataset.readerFootnoteImage = "true";
    }

    const href = anchor.getAttribute("href")?.trim();
    if (!href?.startsWith("#")) return;

    let targetId = href.slice(1);
    try {
      targetId = decodeURIComponent(targetId);
    } catch {
      // Keep malformed-but-usable fragment identifiers as authored.
    }
    const label = normalizeFootnoteLabel(anchor.textContent || anchor.querySelector("img")?.getAttribute("alt") || undefined, index + 1);
    labelsByTargetId.set(targetId, label);
    anchor.dataset.footnoteLabel = label;
  });

  for (const [targetId, label] of labelsByTargetId) {
    const target = doc.getElementById(targetId);
    if (!target) continue;
    setFootnoteTargetMetadata(target, label);
  }

  doc.querySelectorAll<HTMLElement>('[data-reader-role~="footnote"]').forEach((element, index) => {
    if (!labelsByTargetId.has(element.id))
      setFootnoteTargetMetadata(element, normalizeFootnoteLabel(element.textContent || undefined, index + 1));
  });
}
