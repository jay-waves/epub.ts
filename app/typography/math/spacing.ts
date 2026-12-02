// Binary, relation and punctuation entries from the MathJax v4 operator dictionary (Apache-2.0).
const infixOperator = /^(?:[\u{2a}-\u{2d}\u{3a}-\u{3e}\u{b1}\u{b7}\u{d7}\u{f7}\u{338}\u{3f6}\u{2020}-\u{2022}\u{2043}-\u{2044}\u{2190}-\u{21ff}\u{2208}-\u{220d}\u{2212}-\u{2219}\u{221d}\u{2223}-\u{222a}\u{2236}-\u{223e}\u{2240}-\u{22a3}\u{22a6}-\u{22b8}\u{22ba}-\u{22bd}\u{22c4}-\u{22ed}\u{22f2}-\u{22ff}\u{2301}\u{2305}-\u{2306}\u{237c}\u{238b}\u{25b3}\u{25b5}\u{25b9}\u{25bd}\u{25bf}\u{25c3}\u{25ef}\u{2758}\u{2794}-\u{27a1}\u{27a5}-\u{27af}\u{27b1}-\u{27be}\u{27c2}\u{27cb}\u{27cd}\u{27f0}-\u{27ff}\u{2900}-\u{297f}\u{2981}-\u{2982}\u{29b6}-\u{29b9}\u{29bc}\u{29c0}-\u{29c1}\u{29c4}-\u{29c8}\u{29ce}-\u{29d7}\u{29df}\u{29e1}-\u{29e6}\u{29f4}-\u{29fb}\u{2a1d}-\u{2adb}\u{2add}-\u{2aeb}\u{2aee}\u{2af2}-\u{2afb}\u{2afd}-\u{2afe}\u{2b00}-\u{2b11}\u{2b30}-\u{2b4f}\u{2b5a}-\u{2b73}\u{2b76}-\u{2b7d}\u{2b80}-\u{2b8f}\u{2b94}-\u{2b95}\u{2ba0}-\u{2bb8}\u{2bd1}\u{3adc}]|\x21\x3d|\x26\x26|\*\*|\*\x3d|\+\x3d|\x2d\x3d|\x2d\x3e|\.\.|\/\/|\/\x3d|\x3a\x3d|\x3c\x3d|\x3c\x3e|\x3d\x3d|\x3e\x3d|\|\||≂̸|≦̸|≧̸|≪̸|≫̸|≾̸|≿̸|⊏̸|⊐̸|⟂̸|⩽̸|⩾̸|⪯̸|⪰̸|⫝̸)$/u;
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

function isNamedFunction(name: Element) {
  let base: Element | null = name;
  while (base?.matches(groupOrScript)) {
    if (base.matches("mrow, mstyle") && base.childElementCount !== 1) return false;
    base = base.firstElementChild;
  }
  return base?.localName === "mi" && /^\p{L}{2,}$/u.test(base.textContent.trim());
}

function takesFunctionSpace(argument: Element) {
  let first: Element | null = argument;
  while (first?.matches(groupOrScript)) first = first.firstElementChild;
  return first?.matches("mi, mn, mfrac, msqrt, mroot")
    || (first?.localName === "mo" && sign.test(first.textContent.trim())
      && !first.matches('[form]:not([form="prefix" i])'));
}

function spaceFunction(apply: Element) {
  const name = apply.previousElementSibling;
  if (!name || !isNamedFunction(name)) return;

  // KaTeX can place ApplyFunction inside the base of a scripted name.
  // The argument follows the whole script, so the gap belongs outside it.
  const base = apply.parentElement!;
  const parent = base.parentElement;
  const script = parent?.matches("msub, msup, msubsup, munder, mover, munderover")
    && parent.firstElementChild === base && base.matches("mrow") && base.childElementCount === 2
    && !apply.nextElementSibling ? parent : null;
  const atom = script ?? name;
  const argument = (script ?? apply).nextElementSibling;
  if (!argument || !atom.parentElement?.matches(row)) return;

  if (atom.previousElementSibling?.matches("mi, mn")) atom.setAttribute("data-reader-function-start", "");
  if (!takesFunctionSpace(argument)) return;
  if (script) script.setAttribute("data-reader-function-end", "");
  else apply.setAttribute("rspace", "0.166667em");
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
    if (!previous || !op.parentElement?.matches(row)) continue;
    if (op.closest("annotation-xml, mstyle[form], mstyle[lspace], mstyle[rspace]")) continue;
    if (op.matches('[form]:not([form="infix" i]), [fence="true" i], [largeop="true" i], [stretchy="true" i]')) continue;
    const symbol = op.textContent.trim();
    if (symbol === "\u2061") {
      if (!op.hasAttribute("lspace") && !op.hasAttribute("rspace")) {
        functions.push(op);
      }
      continue;
    }
    if (!next) continue;
    if (sign.test(symbol) && !op.hasAttribute("form") && followsOperator(previous)) {
      signs.push(op);
    } else if (infixOperator.test(symbol) && !(op.hasAttribute("lspace") && op.hasAttribute("rspace"))
      && Number(view.getComputedStyle(op).getPropertyValue("math-depth")) > 0) {
      scripts.push(op);
    }
  }

  // Read all computed script depths before any attribute can invalidate styles.
  for (const prefix of signs) prefix.setAttribute("form", "prefix");
  for (const apply of functions) spaceFunction(apply);
  for (const op of scripts) {
    if (!op.hasAttribute("lspace")) op.setAttribute("lspace", "0");
    if (!op.hasAttribute("rspace")) op.setAttribute("rspace", "0");
  }
}
