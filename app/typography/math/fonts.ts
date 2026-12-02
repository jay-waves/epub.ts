import { recordExpandedOffsets } from "../../epub/text-offsets.ts";

const latin = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const greek = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡϴΣΤΥΦΧΨΩ∇αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ";

// Unicode mathematical alphabets have contiguous ranges, with a few older
// letterlike symbols occupying the gaps. Normalize only those dictionary keys.
function alphabet(firstLatin: string, firstDigit = "", firstGreek = "", exceptions = "") {
  const glyphs = new Map<string, string>();
  for (const [base, first] of [[latin, firstLatin], ["0123456789", firstDigit], [greek, firstGreek]]) {
    if (!first) continue;
    const start = first.codePointAt(0)!;
    Array.from(base).forEach((letter, i) => glyphs.set(letter, String.fromCodePoint(start + i)));
  }
  for (const glyph of exceptions) glyphs.set(glyph.normalize("NFKD"), glyph);
  return glyphs;
}

const alphabets = new Map([
  ["normal", alphabet("")],
  ["bold", alphabet("𝐀", "𝟎", "𝚨", "𝟊𝟋")],
  ["italic", alphabet("𝐴", "", "𝛢", "ℎ𝚤𝚥")],
  ["bold-italic", alphabet("𝑨", "𝟎", "𝜜")],
  ["script", alphabet("𝒜", "", "", "ℬℰℱℋℐℒℳℛℯℊℴ")],
  ["bold-script", alphabet("𝓐")],
  ["fraktur", alphabet("𝔄", "", "", "ℭℌℑℜℨ")],
  ["bold-fraktur", alphabet("𝕬")],
  ["double-struck", alphabet("𝔸", "𝟘", "", "ℂℍℕℙℚℝℤℼℽℾℿ⅀")],
  ["sans-serif", alphabet("𝖠", "𝟢")],
  ["bold-sans-serif", alphabet("𝗔", "𝟬", "𝝖")],
  ["sans-serif-italic", alphabet("𝘈", "𝟢")],
  ["sans-serif-bold-italic", alphabet("𝘼", "𝟬", "𝞐")],
  ["monospace", alphabet("𝙰", "𝟶")],
]);

const fontProperties = ["font-family", "font-weight", "font-style", "font-synthesis", "font-variant-caps", "text-transform"];
const mathNamespace = "http://www.w3.org/1998/Math/MathML";

function styleToken(token: MathMLElement, variant: string) {
  const glyphs = alphabets.get(variant)!;
  if (token.localName === "mi") token.setAttribute("data-reader-math-variant", "");
  if (!glyphs.size) return;
  // Text nodes stay in place, including on either side of an XML comment.
  for (const node of token.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE && node.nodeType !== Node.CDATA_SECTION_NODE) continue;
    const text = node as Text;
    const expanded: number[] = [];
    const rendered = text.data.replace(/./gsu, (letter: string, offset: number) => {
      const glyph = glyphs.get(letter) ?? letter;
      if (glyph.length > letter.length) expanded.push(offset);
      return glyph;
    });
    if (rendered !== text.data) {
      recordExpandedOffsets(text, expanded);
      text.data = rendered;
    }
  }
  // Signs such as + have no separate Unicode bold character.
  if (token.localName === "mo" && (variant === "bold" || variant === "bold-italic")
    && /^[\p{S}\p{P}]+$/u.test(token.textContent.trim())
    && !/[\u2100-\u214f\u{1d400}-\u{1d7ff}]/u.test(token.textContent)) {
    token.setAttribute("data-reader-math-bold-operator", "");
  }
}

export function applyMathVariants(root: MathMLElement) {
  const pending: { element: MathMLElement; variant?: string }[] = [{ element: root }];
  while (pending.length) {
    const { element, variant: inherited } = pending.pop()!;
    if (element.namespaceURI !== mathNamespace || element.matches("annotation, annotation-xml")) continue;
    // Inline important declarations outrank the reader's first cascade layer.
    if (element.hasAttribute("style")) {
      for (const name of fontProperties) {
        if (element.style.getPropertyPriority(name) === "important") element.style.removeProperty(name);
      }
    }
    const value = element.getAttribute("mathvariant")?.trim().toLowerCase();
    const variant = value && alphabets.has(value) ? value : inherited;
    if (variant && element.matches("mi, mn, mo, ms, mtext")) styleToken(element, variant);
    for (const child of element.children) pending.push({ element: child as MathMLElement, variant });
  }
}
