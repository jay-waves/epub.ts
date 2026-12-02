import assert from 'node:assert/strict';

const samples = [
  ['mi', 'x'], ['mi', 'α'], ['mi', 'sin'], ['mn', '12'], ['mo', '+'], ['mtext', 'if'],
  ['mi', 'x', 'normal', 'x'], ['mi', 'dt', 'italic', '𝑑𝑡'], ['mi', 'h', 'italic', 'ℎ'],
  ['mi', 'x', 'bold', '𝐱'], ['mi', 'α', 'bold-italic', '𝜶'], ['mn', '42', 'bold', '𝟒𝟐'],
  ['mo', '+', 'bold-italic', '+'], ['mi', 'ϵ∂', 'italic', '𝜖𝜕'],
  ['mtext', 'if', 'italic', '𝑖𝑓'], ['ms', 'if', 'bold-italic', '𝒊𝒇'],
  ['mi', 'Rx', 'double-struck', 'ℝ𝕩'], ['mi', 'Be', 'script', 'ℬℯ'], ['mi', 'A', 'bold-script', '𝓐'],
  ['mi', 'Rg', 'fraktur', 'ℜ𝔤'], ['mi', 'g', 'bold-fraktur', '𝖌'], ['mi', 'x', 'sans-serif', '𝗑'],
  ['mi', 'x', 'bold-sans-serif', '𝘅'], ['mi', 'x', 'sans-serif-italic', '𝘹'],
  ['mi', 'x', 'sans-serif-bold-italic', '𝙭'], ['mi', 'j', 'monospace', '𝚓'],
  ['mi', '𝐭', 'bold', '𝐭'], ['mi', 'ℝ', 'italic', 'ℝ'], ['mi', 'N𝐳', 'bold', '𝐍𝐳'],
];
const slots = [
  token => token,
  token => `<msub><mi>x</mi>${token}</msub>`,
  token => `<msup><mi>x</mi>${token}</msup>`,
  token => `<mfrac><mn>1</mn>${token}</mfrac>`,
  token => `<mtable><mtr><mtd>${token}</mtd></mtr></mtable>`,
  token => `<msqrt>${token}</msqrt>`,
];
const expected = new Map();
function sample(tag, value, variant, rendered = value) {
  const id = `font-case-${expected.size}`;
  expected.set(id, rendered);
  return `<${tag} id="${id}" ${variant ? `mathvariant="${variant}"` : ''}>${value}</${tag}>`;
}

export const publisherFontCss = `
  @layer publisher { #font-layout math * { font-family: monospace !important; font-variant-caps: small-caps !important; } }
  #font-layout math, #font-layout math * { font-style: oblique !important; font-weight: 900 !important; text-transform: uppercase !important; }
`;
export const fontFixture = `<div id="font-layout" class="sans">
  ${slots.map(slot => `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">
    ${samples.map(args => slot(sample(...args))).join('')}
  </math>`).join('')}
  <math xmlns="http://www.w3.org/1998/Math/MathML" mathvariant="bold"><semantics>
    <mrow style="font-family: Courier New !important">
      ${sample('mi', 'x', '', '𝐱')}
      <mstyle mathvariant="normal"><mi mathvariant="bold-italic"><mrow>
        ${sample('mi', 'x', '', '𝒙')}${sample('mo', '+', '', '+')}
      </mrow></mi>${sample('mi', 'x', '', 'x')}</mstyle>
      <mrow id="font-tall">${sample('mo', '(')}<mfrac><mn>1</mn><mn>2</mn></mfrac><mo>)</mo></mrow>
      <munderover>${sample('mo', '∑')}<mn>0</mn><mi>n</mi></munderover>
      <mi id="font-inline-rule" style="font: italic small-caps 900 1em monospace !important; text-transform: uppercase !important; color: teal">x</mi>
      <mi id="font-offsets">a𝐛<!-- split -->cD</mi>
    </mrow>
    <annotation-xml encoding="application/mathml-presentation+xml"><mi id="font-annotation" mathvariant="bold" style="font-family:monospace !important">𝐱</mi></annotation-xml>
  </semantics></math></div>`;

// Check the font that supplied each glyph, including roots, scripts and table cells.
export async function checkMathFaces(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const actual = new Map();
    function collect(node) {
      const attrs = node.attributes ?? [];
      const id = attrs[attrs.indexOf('id') + 1];
      if (expected.has(id)) actual.set(id, node.nodeId);
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) collect(child);
      if (node.contentDocument) collect(node.contentDocument);
    }
    collect(root);
    assert.equal(actual.size, expected.size);
    await Promise.all([...actual].map(async ([id, nodeId]) => {
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      assert.deepEqual(fonts.map(f => f.postScriptName), ['NewCMMath-Regular'], `${id} (${expected.get(id)})`);
    }));
  } finally {
    await cdp.detach();
  }
  const info = await page.evaluate(async () => {
    const doc = document.querySelector('epub-view').renderer.getContents()[0].doc;
    const inline = doc.getElementById('font-inline-rule');
    const style = doc.defaultView.getComputedStyle(inline);
    const annotation = doc.getElementById('font-annotation');
    const tall = doc.getElementById('font-tall');
    const cfi = await import('/app/epub/cfi.ts');
    const source = doc.cloneNode(true);
    const original = source.getElementById('font-offsets');
    original.firstChild.data = 'a𝐛';
    original.lastChild.data = 'cD';
    const sourceRange = source.createRange();
    sourceRange.setStart(original.firstChild, 1);
    sourceRange.setEnd(original.lastChild, 1);
    const anchor = cfi.fromRange(sourceRange);
    const renderedRange = cfi.toRange(doc, cfi.parse(anchor));
    return {
      inline: [inline.textContent, style.fontFamily, style.fontStyle, style.fontWeight, style.fontVariantCaps, style.textTransform, inline.style.color],
      annotation: [annotation.textContent, annotation.hasAttribute('data-reader-math-variant'), annotation.style.getPropertyPriority('font-family')],
      text: Array.from(doc.querySelectorAll('[id^="font-case-"]'), el => el.textContent),
      stretch: tall.firstElementChild.getBoundingClientRect().height / tall.querySelector('mfrac').getBoundingClientRect().height,
      selection: [sourceRange.toString(), renderedRange.toString(), cfi.fromRange(renderedRange) === anchor],
    };
  });
  assert.deepEqual(info.inline, ['𝐱', '"New Computer Modern Math EPUB", math', 'normal', '400', 'normal', 'none', 'teal']);
  assert.deepEqual(info.annotation, ['𝐱', false, 'important']);
  assert.deepEqual(info.text, [...expected.values()]);
  assert.deepEqual(info.selection, ['𝐛c', '𝐛𝐜', true]);
  assert.ok(info.stretch > 0.94);
}
