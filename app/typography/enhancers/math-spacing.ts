const infixOperator = new RegExp(__EPUB_TS_INFIX_PATTERN__, "u");
const sign = /^[+−±∓-]$/u;
const row = "math, mrow, mtd, msqrt, mstyle, mpadded, mphantom, menclose";
const groupOrScript = "mrow, mstyle, semantics, msub, msup, msubsup, munder, mover, munderover, mmultiscripts";

function followsOperator(previous: Element) {
  if (previous.localName !== "mo" || previous.matches('[form="postfix" i]')) return false;
  const symbol = previous.textContent.trim();
  if (/^\p{Ps}$/u.test(symbol)) return true;
  if (previous.matches('[fence="true" i]')) return previous.matches('[form="prefix" i]');
  return infixOperator.test(symbol) || /^[\u2061-\u2064]$/u.test(symbol);
}

function namedFunctionBeforeOperand(name: Element, argument: Element) {
  let base: Element | null = name;
  let first: Element | null = argument;
  while (base?.matches(groupOrScript)) {
    if (base.matches("mrow, mstyle") && base.childElementCount !== 1) return false;
    base = base.firstElementChild;
  }
  while (first?.matches(groupOrScript)) first = first.firstElementChild;
  if (base?.localName !== "mi" || !/^\p{L}{2,}$/u.test(base.textContent.trim())) return false;
  return first?.matches("mi, mn, mfrac, msqrt, mroot")
    || (first?.localName === "mo" && sign.test(first.textContent.trim())
      && !first.matches('[form]:not([form="prefix" i])'));
}

export function applyNativeMathSpacing(doc: Document) {
  const view = doc.defaultView;
  if (!view) return;
  const signs: Element[] = [];
  const functions: Element[] = [];
  const scripts: Element[] = [];
  for (const op of doc.querySelectorAll("math mo")) {
    const previous = op.previousElementSibling;
    const next = op.nextElementSibling;
    if (!previous || !next || !op.parentElement?.matches(row)) continue;
    if (op.closest("annotation-xml, mstyle[form], mstyle[lspace], mstyle[rspace]")) continue;
    if (op.matches('[form]:not([form="infix" i]), [fence="true" i], [largeop="true" i], [stretchy="true" i]')) continue;
    const symbol = op.textContent.trim();
    if (symbol === "\u2061") {
      if (!op.hasAttribute("lspace") && !op.hasAttribute("rspace") && namedFunctionBeforeOperand(previous, next)) {
        functions.push(op);
      }
    } else if (sign.test(symbol) && !op.hasAttribute("form") && followsOperator(previous)) {
      signs.push(op);
    } else if (infixOperator.test(symbol) && !(op.hasAttribute("lspace") && op.hasAttribute("rspace"))
      && Number(view.getComputedStyle(op).getPropertyValue("math-depth")) > 0) {
      scripts.push(op);
    }
  }

  // Read all computed script depths before any attribute can invalidate styles.
  for (const prefix of signs) prefix.setAttribute("form", "prefix");
  for (const apply of functions) apply.setAttribute("rspace", "0.166667em");
  for (const op of scripts) {
    if (!op.hasAttribute("lspace")) op.setAttribute("lspace", "0");
    if (!op.hasAttribute("rspace")) op.setAttribute("rspace", "0");
  }
}
