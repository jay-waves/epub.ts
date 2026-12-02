import { applyNativeMathSpacing } from "./spacing";
import { alignMathColumns } from "./tables";

export const MATH_FONT_QUERY = '1em "New Computer Modern Math EPUB"';

export function normalizeMathContent(doc: Document) {
  const roots = doc.querySelectorAll<MathMLElement>("math");
  if (!roots.length) return false;
  for (const root of roots) root.style.setProperty("font-size", "1em", "important");
  normalizeTextSubscripts(doc);
  normalizeMathTextSpacing(doc);
  return true;
}

// Run after the document fonts and reader styles are ready for measurement.
export function typesetMath(doc: Document) {
  alignMathColumns(doc);
  normalizeFractionRules(doc);
  expandNativeMathFences(doc);
  compactMathFences(doc);
  applyNativeMathBold(doc);
  applyNativeMathItalics(doc);
  applyMathScriptFont(doc);
  applyNativeMathSpacing(doc);
}

const MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML";
const MATH_TEXT_SPACING = "0.25em";
function normalizeMathTextSpacing(doc: Document) {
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
function normalizeTextSubscripts(doc: Document) {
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

function normalizeFractionRules(doc: Document) {
  const thickness = new Map([["thin", "50%"], ["medium", "100%"], ["thick", "200%"]]);
  for (const frac of doc.querySelectorAll("math mfrac[linethickness]")) {
    const value = thickness.get(frac.getAttribute("linethickness")!.trim().toLowerCase());
    if (value) frac.setAttribute("linethickness", value);
  }
}

/** Expand legacy fences into operators supported by native MathML Core. */
function expandNativeMathFences(doc: Document) {
  for (const fence of doc.querySelectorAll("math mfenced")) {
    const row = doc.createElementNS(MATHML_NAMESPACE, "mrow");
    for (const attr of fence.attributes) {
      if (!["open", "close", "separators"].includes(attr.name)) row.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    const operator = (text: string, attribute: string) => {
      const mo = doc.createElementNS(MATHML_NAMESPACE, "mo");
      mo.setAttribute(attribute, "true");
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
function compactMathFences(doc: Document) {
  for (const row of doc.querySelectorAll("math mrow, math")) {
    const left = row.firstElementChild;
    const right = row.lastElementChild;
    if (left?.localName !== "mo" || right?.localName !== "mo") continue;
    const pair = left.textContent.trim() + right.textContent.trim();
    if (pair !== "()" && pair !== "[]") continue;
    if (row.querySelector(":not(mrow, mi, mn, mo), [minsize], [maxsize], [largeop], [mathsize], [style]")) continue;
    if ([...row.querySelectorAll("mo")].some(op => !/^[()[\]+−=.,·×/\-]$/u.test(op.textContent.trim()))) continue;
    if (!left.hasAttribute("stretchy")) left.setAttribute("stretchy", "false");
    if (!right.hasAttribute("stretchy")) right.setAttribute("stretchy", "false");
  }
}

function applyMathScriptFont(doc: Document) {
  // Set the family on the tokens: an EPUB can specify a code font on either
  // the script row or its letters, including via an inline !important rule.
  const script = "math :is(msub, msup, msubsup, mmultiscripts) > :not(:first-child)";
  const tokens = ":is(mi, mn, mo, mtext)";
  for (const token of doc.querySelectorAll<MathMLElement>(`${script}${tokens}, ${script} ${tokens}`)) {
    if (!token.closest('[mathvariant="monospace" i]')) {
      token.style.setProperty("font-family", '"New Computer Modern Math EPUB", math', "important");
    }
  }
}

/** Native mi only auto-italicizes a single letter. Honor legacy explicit italics. */
function applyNativeMathItalics(doc: Document) {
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
function applyNativeMathBold(doc: Document) {
  for (const token of doc.querySelectorAll('math mi[mathvariant="bold" i]')) {
    if (token.children.length || !/^\s*[A-Za-z𝐀-𝐙𝐚-𝐳]+\s*$/u.test(token.textContent)) continue;
    const letters = token.textContent.normalize("NFKC");
    if (letters !== token.textContent) token.textContent = letters;
    token.setAttribute("data-reader-math-bold", "");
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
