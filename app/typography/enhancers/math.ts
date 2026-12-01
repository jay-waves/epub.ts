import {
  cacheMathSvg,
  clearBookMathSvgCache,
  getCachedMathSvg,
} from "./math-svg-cache";

type MathJaxSvgModule = typeof import("./mathjax-svg");
type MathJaxSvgRenderer = ReturnType<MathJaxSvgModule["createMathJaxSvgRenderer"]>;

type RenderedFormula = {
  formula: MathMLElement;
  container: Element;
};

const MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML";
const MATH_TEXT_SPACING = "0.25em";
let mathRendererReady: Promise<MathJaxSvgRenderer> | null = null;
let pendingMathRender = Promise.resolve();

export async function clearMathCache() {
  clearBookMathSvgCache();
  const rendererReady = mathRendererReady;
  if (!rendererReady) return;

  await enqueueMathRender(async () => {
    const renderer = await rendererReady;
    renderer.reset();
    clearBookMathSvgCache();
  }).catch(() => undefined);
}

export function prepareMathRenderer() {
  if (mathRendererReady) return mathRendererReady;

  const pending = import("./mathjax-svg")
    .then((mathJax) => mathJax.createMathJaxSvgRenderer());
  mathRendererReady = pending;
  void pending.catch(() => {
    if (mathRendererReady === pending) mathRendererReady = null;
  });
  return pending;
}

export async function renderMathDocument(
  doc: Document,
  signal: AbortSignal,
  rendererReady?: Promise<MathJaxSvgRenderer>,
) {
  normalizeLatinMathIdentifiers(doc);

  const formulas = doc.querySelectorAll<MathMLElement>('math[display="block" i]');
  if (!formulas.length) return;

  let renderer: MathJaxSvgRenderer;
  try {
    renderer = await (rendererReady ?? prepareMathRenderer());
  } catch (error) {
    console.warn("Failed to load MathJax; keeping native MathML.", error);
    return;
  }
  if (signal.aborted) return;

  await enqueueMathRender(() => renderMathFormulas(doc, formulas, renderer, signal));
}

function enqueueMathRender(render: () => Promise<void>) {
  const result = pendingMathRender.then(render);
  pendingMathRender = result.then(() => undefined, () => undefined);
  return result;
}

async function renderMathFormulas(
  doc: Document,
  formulas: NodeListOf<MathMLElement>,
  renderer: MathJaxSvgRenderer,
  signal: AbortSignal,
) {
  const rendered: RenderedFormula[] = [];
  for (const formula of formulas) {
    if (!formula.isConnected || signal.aborted) return;

    try {
      const style = doc.defaultView?.getComputedStyle(formula);
      const em = Number.parseFloat(style?.fontSize ?? "") || 16;
      const containerWidth = formula.parentElement?.clientWidth
        || doc.documentElement.clientWidth
        || 80 * em;
      const source = new XMLSerializer().serializeToString(formula);
      const options = {
        containerWidth,
        em,
        ex: em / 2,
        family: style?.fontFamily ?? "",
      };
      const cacheKey = JSON.stringify([source, options]);
      const cached = getCachedMathSvg(cacheKey);
      const container = cached
        ? parseMathContainer(doc, cached)
        : await renderer.render(source, options);
      if (!cached && container) cacheMathSvg(cacheKey, container.outerHTML);
      if (!formula.isConnected || signal.aborted) return;
      if (!container || container.localName !== "mjx-container") continue;
      renderer.mount(doc, container);
      rendered.push({ formula, container });
    } catch (error) {
      console.warn("Failed to render a MathML expression; keeping the native formula.", error);
    }
  }

  if (signal.aborted) return;

  for (const { formula, container: sourceContainer } of rendered) {
    if (!formula.isConnected) continue;

    const container = doc.importNode(sourceContainer, true);
    decorateMathContainer(container, formula);
    formula.replaceWith(container);
  }
}

function parseMathContainer(doc: Document, markup: string) {
  const template = doc.createElement("template");
  template.innerHTML = markup;
  return template.content.firstElementChild;
}

export function normalizeMathTextSpacing(doc: Document) {
  for (const text of doc.querySelectorAll('math[display="block" i] mtext')) {
    const value = text.textContent ?? "";
    if (!text.parentElement?.matches("math, mrow, mtd, msqrt, mstyle, mpadded, mphantom, menclose")) continue;

    if (/^\p{L}/u.test(value) && needsMathTextSpace(text.previousElementSibling)) {
      text.before(createMathSpace(doc));
    }
    if (/\p{L}$/u.test(value) && needsMathTextSpace(text.nextElementSibling)) {
      text.after(createMathSpace(doc));
    }
  }
}

function needsMathTextSpace(sibling: Element | null) {
  return sibling?.matches("mi, mn, mrow, mfrac, msqrt, mroot, msub, msup, msubsup, munder, mover, munderover");
}

function createMathSpace(doc: Document) {
  const space = doc.createElementNS(MATHML_NAMESPACE, "mspace");
  space.setAttribute("width", MATH_TEXT_SPACING);
  return space;
}

/** Some exporters leave the tail of an upright subscript label on the baseline. */
export function normalizeTextSubscripts(doc: Document) {
  for (const script of doc.querySelectorAll("math msub")) {
    // Only siblings in a math row are consecutive tokens. In a fraction or
    // another script they can be separate operands.
    if (!script.parentElement?.matches("math, mrow, mtd, msqrt, mstyle, mpadded, mphantom, menclose")) continue;
    const subscript = script.children[1];
    if (!isSingleLetterTextSubscript(subscript)) continue;

    const continuation: Element[] = [];
    let sibling = script.nextElementSibling;
    while (isSingleLetterIdentifier(sibling)
      && (!sibling.hasAttribute("mathvariant") || sibling.getAttribute("mathvariant") === "normal")) {
      continuation.push(sibling);
      sibling = sibling.nextElementSibling;
    }
    if (!continuation.length) continue;
    // A single inline neighbor can be an implicit product, as in x_i y.
    if (continuation.length === 1 && !script.closest('math[display="block" i]')) continue;
    subscript.textContent = [subscript, ...continuation]
      .map(letter => letter.textContent?.trim() ?? "").join("");
    for (const letter of continuation) letter.remove();
  }
}

export function normalizeFractionRules(doc: Document) {
  const thickness = new Map([["thin", "50%"], ["medium", "100%"], ["thick", "200%"]]);
  for (const frac of doc.querySelectorAll("math mfrac[linethickness]")) {
    const value = thickness.get(frac.getAttribute("linethickness")!.trim().toLowerCase());
    if (value) frac.setAttribute("linethickness", value);
  }
}

/** Expand legacy fences into operators supported by native MathML Core. */
export function expandNativeMathFences(doc: Document) {
  for (const fence of doc.querySelectorAll("math mfenced")) {
    const row = doc.createElementNS(MATHML_NAMESPACE, "mrow");
    for (const attr of fence.attributes) {
      if (!["open", "close", "separators"].includes(attr.name)) row.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    const operator = (text: string, attribute: string) => {
      const mo = doc.createElementNS(MATHML_NAMESPACE, "mo");
      mo.setAttribute(attribute, "true");
      if (attribute === "fence") mo.setAttribute("stretchy", "true");
      mo.textContent = text;
      return mo;
    };
    const open = (fence.getAttribute("open") ?? "(").trim();
    const close = (fence.getAttribute("close") ?? ")").trim();
    const separators = [...(fence.getAttribute("separators") ?? ",").replace(/\s/g, "")];
    if (open) row.append(operator(open, "fence"));
    const items = [...fence.children];
    const content = items.length > 1 ? doc.createElementNS(MATHML_NAMESPACE, "mrow") : row;
    if (content !== row) row.append(content);
    items.forEach((item, index) => {
      if (index && separators.length) content.append(operator(separators[Math.min(index - 1, separators.length - 1)], "separator"));
      content.append(item);
    });
    if (close) row.append(operator(close, "fence"));
    fence.replaceWith(row);
  }
}

/** Keep nested delimiters at text size when their entire row is ordinary tokens. */
export function compactMathFences(doc: Document) {
  for (const row of doc.querySelectorAll("math mrow, math")) {
    const left = row.firstElementChild;
    const right = row.lastElementChild;
    if (left?.localName !== "mo" || right?.localName !== "mo") continue;
    const pair = left.textContent.trim() + right.textContent.trim();
    if (pair !== "()" && pair !== "[]") continue;
    if (row.children.length === 3) {
      let content = row.children[1];
      while (content.localName === "mrow" && content.children.length === 1) content = content.children[0];
      if (content.localName === "mtable") {
        content.setAttribute("data-reader-matrix", "");
        continue;
      }
    }
    if (row.querySelector(":not(mrow, mi, mn, mo), [minsize], [maxsize], [largeop], [mathsize], [style]")) continue;
    if ([...row.querySelectorAll("mo")].some(op => !/^[()[\]+−=.,·×/\-]$/u.test(op.textContent.trim()))) continue;
    left.setAttribute("stretchy", "false");
    right.setAttribute("stretchy", "false");
  }
}

export function applyMathSubscriptFont(doc: Document) {
  // Set the family on the tokens: an EPUB can specify a code font on either
  // the script row or its letters, including via an inline !important rule.
  const subscript = "math :is(msub, msubsup) > :nth-child(2)";
  const tokens = ":is(mi, mn, mo, mtext)";
  for (const token of doc.querySelectorAll<MathMLElement>(`${subscript}${tokens}, ${subscript} ${tokens}`)) {
    if (!token.closest('[mathvariant="monospace" i]')) {
      token.style.setProperty("font-family", '"New Computer Modern Math EPUB", math', "important");
    }
  }
}

/** Native mi only auto-italicizes a single letter. Honor legacy explicit italics. */
export function applyNativeMathItalics(doc: Document) {
  for (const token of doc.querySelectorAll('math mi[mathvariant="italic" i]')) {
    if (token.children.length || !/^\s*[A-Za-z]{2,}\s*$/u.test(token.textContent)) continue;
    token.textContent = token.textContent.replace(/[A-Za-z]/g, letter => {
      if (letter === "h") return "ℎ"; // Unicode's mathematical italic h is outside the alphabet range.
      const code = letter.charCodeAt(0);
      return String.fromCodePoint(code >= 97 ? 0x1D44E + code - 97 : 0x1D434 + code - 65);
    });
  }
}

/** Use ordinary Latin letters to select the regular upright mathematical glyphs. */
export function applyNativeMathBold(doc: Document) {
  for (const token of doc.querySelectorAll('math mi[mathvariant="bold" i]')) {
    if (token.children.length || !/^\s*[A-Za-z𝐀-𝐙𝐚-𝐳]+\s*$/u.test(token.textContent)) continue;
    const letters = token.textContent.normalize("NFKC");
    if (letters !== token.textContent) token.textContent = letters;
    token.setAttribute("data-reader-math-bold", "");
  }
}

function normalizeLatinMathIdentifiers(doc: Document) {
  for (const identifier of doc.querySelectorAll('math[display="block" i] mi')) {
    const text = identifier.textContent?.trim() ?? "";
    if (!/^[A-Za-z]+$/u.test(text)) continue;

    const variant = identifier.getAttribute("mathvariant")?.toLowerCase() ?? "";
    if (!["", "normal", "italic", "bold", "bold-italic"].includes(variant)) continue;

    identifier.setAttribute("data-reader-math-latin", "true");
    identifier.setAttribute("mathvariant", "normal");
    const italic = variant === "italic" || variant === "bold-italic" || (!variant && text.length === 1);
    identifier.setAttribute("data-reader-math-style", italic ? "italic" : "normal");
    if (variant === "bold" || variant === "bold-italic") {
      identifier.setAttribute("data-reader-math-weight", "semibold");
    }
  }

  for (const token of doc.querySelectorAll('math[display="block" i] :is(mtext, mo)')) {
    const text = token.textContent?.trim() ?? "";
    if (/^[A-Za-z]{2,}$/u.test(text)) token.setAttribute("data-reader-math-text", "true");
  }
}

function isSingleLetterTextSubscript(element: Element | undefined): element is Element {
  return element?.localName === "mi"
    && element.getAttribute("mathvariant") === "normal"
    && isSingleLetter(element.textContent);
}

function isSingleLetterIdentifier(element: Element | null): element is Element {
  return element?.localName === "mi" && isSingleLetter(element.textContent);
}

function isSingleLetter(value: string | null) {
  return /^\p{L}$/u.test(value?.trim() ?? "");
}

function decorateMathContainer(container: Element, formula: MathMLElement) {
  container.classList.add("reader-math");
  if (formula.id) container.id = formula.id;
  const altText = formula.getAttribute("alttext")?.trim();
  if (!altText) return;

  container.setAttribute("aria-label", altText);
  container.setAttribute("role", "math");
  container.querySelector("svg")?.setAttribute("aria-hidden", "true");
}
