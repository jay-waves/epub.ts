import assert from 'node:assert/strict';
import { chromium } from '/home/jay-waves/.local/lib/node_modules/playwright/index.mjs';
import { ZipFile } from 'yazl';
import { checkMathFaces, fontFixture, publisherFontCss } from './math-font-cases.mjs';

const zip = new ZipFile();
const math = 'http://www.w3.org/1998/Math/MathML';
const labels = ['cool', 'surface', 'warm', 'highlight'];
const splitLabel = word => `<msub><mi mathvariant="bold">c</mi><mi style="font-family: Courier New !important" mathvariant="normal">${word[0]}</mi></msub>`
  + [...word.slice(1)].map(letter => `<mi>${letter}</mi>`).join('');
const labelRows = labels.map(word => `<mtr><mtd><mrow>${splitLabel(word)}<mo>,</mo><mi>z</mi></mrow></mtd></mtr>`).join('');
const fraction = '<mfrac><mi>x</mi><mi>y</mi></mfrac>';
const cell = contents => `<mtr><mtd>${contents}</mtd></mtr>`;
// Expected left and right gaps in mathematical units (18 per em).
const operator = (text, gaps, attributes = '') => `<mo data-mu="${gaps}" ${attributes}>${text}</mo>`;
const infix = (...args) => `<mrow><mi>i</mi>${operator(...args)}<mn>1</mn></mrow>`;
const application = (name, argument, gaps, attributes) =>
  `<mrow>${name}${operator('&#x2061;', gaps, attributes)}${argument}</mrow>`;
const x = '<mi>x</mi>';
const sin = '<mi>sin</mi>';
const body = `<p>Inline <math xmlns="${math}"><msub><mi>x</mi><mi style="font-family: monospace" mathvariant="normal">i</mi></msub><mi>y</mi></math>.</p>
  <math xmlns="${math}" display="block" id="vertex-set"><semantics><mrow>
    <mo stretchy="false">{</mo><msub><mi>v</mi><mn>0</mn></msub><mo>,</mo><msub><mi>v</mi><mn>1</mn></msub>
    <mo>,</mo><mo>.</mo><mo>.</mo><mo>.</mo><mo>,</mo><msub><mi>v</mi><mrow><mi>n</mi><mo>-</mo><mn>1</mn></mrow></msub>
    <mo stretchy="false">}</mo><mo>,</mo></mrow></semantics></math>
  <math xmlns="${math}" display="block" id="equation"><mrow><mo>(</mo><mfrac><mi>a</mi><mi>b</mi></mfrac><mo>)</mo><mo>=</mo>
  <mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr><mtr><mtd><mn>3</mn></mtd><mtd><mn>4</mn></mtd></mtr></mtable></mrow></math>
  <figure><figcaption>Parameter <math xmlns="${math}" id="caption-symbol" style="font-size: 30px !important"><mi>x</mi></math></figcaption></figure>
  <p class="equation" id="numbered-wide"><span class="label">(12)</span><math xmlns="${math}" display="block">
    <mi>x</mi><mo>=</mo><mspace width="60em"/><mi>y</mi></math></p>
  <p class="equation" id="cases"><span class="label">(9.47)</span><math xmlns="${math}" display="block"><semantics><mrow>
    <mi>k</mi><mo>=</mo><mfenced id="brace" open="{" close="" separators=""><mrow><mtable>
    ${cell(fraction)}${cell('<mfenced separators=""><mi>x</mi><mo>-</mo><mn>1</mn></mfenced>')}${cell('<mn>1</mn>')}
    </mtable></mrow></mfenced></mrow></semantics></math></p>
  <p><math xmlns="${math}" id="inline-frac">${fraction}</math></p>
  <math xmlns="${math}" display="block" id="nested-fences"><mfenced><mfenced separators=""><mi>x</mi><mo>+</mo><mi>y</mi></mfenced></mfenced>
    <mrow id="explicit-fences"><mo stretchy="true">[</mo><mi>x</mi><mo stretchy="false">]</mo></mrow>
    <mo>+</mo><mfenced id="fraction-fence">${fraction}</mfenced></math>
  <math xmlns="${math}" display="block" id="words"><mrow><mi>x</mi><mtext>if</mtext><mi>y</mi><mo>,</mo>
    <mtext>otherwise</mtext><mspace width="0.5em"/><mn>0</mn></mrow>
    <mfrac><mtext>total</mtext><mi>n</mi></mfrac></math>
  <math xmlns="${math}" display="block" id="deep"><mfrac linethickness="thick"><mi>a</mi><mrow>
    <mfrac linethickness="thin"><mi>b</mi><mfrac linethickness="0"><mi>c</mi><mi>d</mi></mfrac></mfrac>
  </mrow></mfrac></math>
  <div id="code-scroll" style="overflow-x:auto"><pre style="min-width:900px">const total = a + b;</pre></div>
  <math xmlns="${math}" display="block" id="wide"><mrow><mi>x</mi><mspace width="60em"/><mi>y</mi></mrow></math>
  <math xmlns="${math}" display="block" id="sizes"><mi>x</mi><mo>=</mo>
    <mtable>${cell(fraction)}</mtable><mo>+</mo>
    <mtable displaystyle="false">${cell(fraction)}</mtable><mo>+</mo>
    <mfrac>${fraction}<msup><mi>y</mi><mn>2</mn></msup></mfrac>
  </math>
  <p><math xmlns="${math}" id="nuclide"><mmultiscripts><mi mathvariant="normal">Fe</mi>
    <none/><mrow><mn style="font-family:Courier New !important">2</mn><mo>+</mo></mrow>
    <mprescripts/><mn style="font-family:Courier New !important">26</mn><mn style="font-family:Courier New !important">56</mn>
  </mmultiscripts></math> <math xmlns="${math}" id="powers">
    <msup><mi>x</mi><mn style="font-family:Courier New !important">2</mn></msup>
    <msubsup><mi>T</mi><mi>i</mi><mi mathvariant="monospace" style="font-family:monospace">j</mi></msubsup>
  </math></p>
  <math xmlns="${math}" display="block" id="limits">
    <munderover><mo movablelimits="false">∑</mo><mn>0</mn><mi>n</mi></munderover>
    <msubsup><mo>∫</mo><mn>0</mn><mi>t</mi></msubsup>
    <mover accent="true"><mi>i</mi><mo>̂</mo></mover>
  </math>
  <math xmlns="${math}" display="block" id="row-align"><mtable columnalign="right">
    <mtr columnalign="left"><mtd><mi>x</mi></mtd><mtd columnalign="center"><mi>y</mi></mtd></mtr>
  </mtable></math>
  <math xmlns="${math}" display="block" id="spans"><mtable columnalign="right center left">
    <mtr><mtd rowspan="2"><mn>1</mn></mtd><mtd columnspan="2"><mi>A</mi></mtd><mtd><mn>3</mn></mtd></mtr>
    <mtr columnalign="left right center"><mtd><mn>2</mn></mtd><mtd columnalign="left"><mi>B</mi></mtd></mtr>
  </mtable></math>
  <math xmlns="${math}" display="block" id="derivative"><mfrac><mi>d</mi><mrow><mi mathvariant="italic">dt</mi></mrow></mfrac>
    <mi>sin</mi><mi>t</mi></math>
  <math xmlns="${math}" display="block" id="vectors"><mtable columnalign="right left" columnspacing="0em">
    <mtr><mtd><mi mathvariant="bold">𝐭</mi></mtd><mtd><mo>=</mo><mi mathvariant="bold">N</mi><mo>·</mo><mi mathvariant="bold">l</mi></mtd></mtr>
    <mtr><mtd><mi>longlabel</mi></mtd><mtd><mo>=</mo><mi>x</mi></mtd></mtr>
  </mtable></math>
  <h3 style="text-transform:uppercase"><em><math xmlns="${math}" id="heading-math">
    <mn>2</mn><mi>sin</mi><mo>&#x2061;</mo><mi>x</mi>
  </math></em></h3>
  <math xmlns="${math}" id="scripted-function">
    <mn>2</mn><msub><mrow><mi>log</mi><mo>&#x2061;</mo></mrow><mn>2</mn></msub><mi>x</mi>
  </math>
  <math xmlns="${math}" id="scripted-fenced">
    <msup><mrow><mi>sin</mi><mo>&#x2061;</mo></mrow><mn>2</mn></msup><mo>(</mo><mi>x</mi><mo>)</mo>
  </math>
  <math xmlns="${math}" display="block" id="labels"><mtable>${labelRows}
  <mtr><mtd><mrow><msub><mi>r</mi><mi>i</mi></msub><mi>n</mi></mrow></mtd></mtr></mtable></math>
  <math xmlns="${math}" display="block">
    ${infix('+', '4 4')}${infix('=', '5 5')}
    <msubsup><mi>p</mi>${infix('+', '0 0')}${infix('−', '0 0')}</msubsup>
    <munderover><mo>∑</mo>${infix('=', '0 0')}${infix(',', '0 0')}</munderover>
    <mroot>${x}${infix('−', '0 0')}</mroot>
    <msub>${x}<mstyle scriptlevel="0">${infix('+', '4 4')}</mstyle></msub>
    <msub>${x}${infix('≤', '9 0', 'lspace="0.5em"')}</msub>
  </math>
  <p><math xmlns="${math}"><mfrac>${infix('=', '0 0')}<mn>2</mn></mfrac></math></p>
  <math xmlns="${math}" display="block">
    <mrow>${x}<mo>=</mo>${operator('−', '5 0')}${x}</mrow>
    <mrow>${x}<mo>×</mo>${operator('±', '3 0')}${x}</mrow>
    <mrow><mo>(</mo>${operator('−', '0 0')}${x}<mo>)</mo>${operator('−', '4 4')}${x}</mrow>
    <mrow>${x}<mo>=</mo>${operator('−', '9 4', 'form="infix"')}${x}</mrow>
  </math>
  <math xmlns="${math}" display="block">
    ${application(sin, x, '0 3')}${application('<msub><mi>log</mi><mn>2</mn></msub>', x, '0 3')}
    ${application(sin, `<mrow><mo>(</mo>${x}<mo>)</mo></mrow>`, '0 0')}${application('<mi>f</mi>', x, '0 0')}
    ${application(sin, x, '6 0', 'lspace="0.333333em"')}${application(sin, x, '0 0', 'rspace="0"')}
    <mrow>${sin}${operator('&#x2062;', '0 0')}${x}</mrow>
    <mrow>${sin}${operator('&#x2061;', '0 3')}${operator('−', '3 0')}${x}</mrow>
  </math>`;
for (const [name, contents] of Object.entries({
  'mimetype': 'application/epub+zip',
  'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'book.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Math test</dc:title></metadata><manifest><item href="chapter.xhtml" id="c" media-type="application/xhtml+xml" properties="mathml"/></manifest><spine><itemref idref="c"/></spine></package>',
  'chapter.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Math</title><style>${publisherFontCss}</style></head><body>${body}${fontFixture}${'<p>Reading text.</p>'.repeat(140)}</body></html>`,
})) zip.addBuffer(Buffer.from(contents), name);
zip.end();
const chunks = [];
for await (const chunk of zip.outputStream) chunks.push(chunk);
const file = { buffer: Buffer.concat(chunks), name: 'math.epub', mimeType: 'application/epub+zip' };
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 520, height: 700 } });
  const url = new URL(process.env.EPUB_TEST_URL ?? 'http://localhost:5173');
  await page.goto(url.href);
  await page.locator('input[type=file]').setInputFiles(file);
  async function inspect(mode) {
    await page.waitForFunction(mode => {
      const view = document.querySelector('epub-view');
      return view?.renderMode === mode && view.renderer?.getContents()[0]?.doc.getElementById('equation')
        && !document.querySelector('.reader-frame--pending');
    }, mode);
    return page.evaluate(() => {
      const doc = document.querySelector('epub-view').renderer.getContents()[0].doc;
      const block = doc.getElementById('equation');
      const inline = doc.querySelector('p math');
      const frac = block.querySelector('mfrac');
      const rect = el => el.getBoundingClientRect();
      const size = selector => {
        const el = doc.querySelector(selector);
        return el && parseFloat(doc.defaultView.getComputedStyle(el).fontSize);
      };
      const label = rect(doc.querySelector('#cases > .label'));
      const cases = rect(doc.querySelector('#cases > math'));
      const longEquation = doc.getElementById('numbered-wide');
      const longLabel = rect(longEquation.querySelector('.label'));
      const longMath = rect(longEquation.querySelector('math'));
      const brace = doc.querySelector('#brace > mo');
      const set = doc.getElementById('vertex-set');
      return {
        namedGaps: ['#heading-math', '#scripted-function'].map(selector => {
          const math = doc.querySelector(selector);
          const name = math.children[1];
          const mu = parseFloat(doc.defaultView.getComputedStyle(name).fontSize) / 18;
          return [(rect(name).left - rect(math.firstElementChild).right) / mu,
            (rect(math.lastElementChild).left - rect(name).right) / mu];
        }),
        headingStyle: ['fontStyle', 'fontWeight', 'textTransform'].map(key =>
          doc.defaultView.getComputedStyle(doc.querySelector('#heading-math mn'))[key]),
        fencedMargin: doc.defaultView.getComputedStyle(doc.querySelector('#scripted-fenced msup')).marginInlineEnd,
        operatorGaps: [...doc.querySelectorAll('mo[data-mu]')].map(op => {
          const mu = parseFloat(doc.defaultView.getComputedStyle(op).fontSize) / 18;
          const { left, right } = rect(op);
          return {
            expression: op.parentElement.textContent.trim(),
            actual: [(left - rect(op.previousElementSibling).right) / mu, (rect(op.nextElementSibling).left - right) / mu],
            expected: op.getAttribute('data-mu').split(' ').map(Number),
          };
        }),
        setBox: [set.scrollWidth, set.clientWidth, set.scrollHeight, set.clientHeight, doc.defaultView.getComputedStyle(set).overflowY],
        scrollEnds: ['wide', 'code-scroll'].map(id => {
          const el = doc.getElementById(id);
          const end = el.scrollWidth - el.clientWidth;
          el.scrollLeft = end;
          const reached = end > 0 && Math.abs(el.scrollLeft - end) <= 1;
          el.scrollLeft = 0;
          return reached && doc.defaultView.getComputedStyle(el).scrollbarWidth === 'thin';
        }),
        compactFences: [...doc.querySelectorAll('#nested-fences > mrow:first-child mo[fence]')].map(op => op.getAttribute('stretchy')),
        tallFence: rect(doc.querySelector('#fraction-fence > mo')).height / rect(doc.querySelector('#fraction-fence > mfrac')).height,
        explicitFences: [...doc.querySelectorAll('#explicit-fences mo')].map(el => el.getAttribute('stretchy')),
        wrappedNumber: longLabel.top >= longMath.bottom - 1 && Math.abs(longLabel.right - rect(longEquation).right) <= 1,
        captionMatches: size('figcaption') === size('#caption-symbol'),
        aligned: label.left >= cases.right - 1 && Math.abs(label.top + label.height / 2 - cases.top - cases.height / 2) < 2,
        brace: brace && [brace.textContent, rect(brace).height / rect(doc.querySelector('#brace mtable')).height],
        derivative: [...doc.querySelectorAll('#derivative mi')].map(el => el.textContent),
        wordSpaces: [...doc.querySelectorAll('#words mspace')].map(space => space.getAttribute('width')),
        conditionGaps: [...doc.querySelectorAll('#words mtext')].filter(el => el.textContent === 'if').flatMap(el =>
          [rect(el).left - rect(el.previousElementSibling.previousElementSibling).right,
           rect(el.nextElementSibling.nextElementSibling).left - rect(el).right]),
        deep: [...doc.querySelectorAll('#deep mi')].map(el => parseFloat(doc.defaultView.getComputedStyle(el).fontSize)),
        rules: [...doc.querySelectorAll('#deep mfrac')].map(el => el.getAttribute('linethickness')),
        sizes: {
          text: size('p'), inline: size('p math mi'), inlineFraction: size('#inline-frac mi'),
          variable: size('#sizes > mi'), numerator: size('#equation mfrac > mi'),
          denominator: size('#equation mfrac > mi:last-child'), table: size('#sizes mtable mi'),
          compact: size('#sizes [displaystyle="false"] mi'), nested: size('#sizes > mfrac mfrac mi'),
          exponent: size('#sizes msup mn'),
        },
        fontLoaded: [...doc.fonts].some(f => f.family.includes('New Computer Modern Math EPUB') && f.status === 'loaded'),
        font: doc.defaultView.getComputedStyle(inline).fontFamily,
        subFonts: [...doc.querySelectorAll('p math msub > mi:nth-child(2), #labels msub > mi:nth-child(2)')]
          .map(el => doc.defaultView.getComputedStyle(el).fontFamily),
        scriptFonts: [...doc.querySelectorAll('#nuclide mn, #powers mn')].map(el => doc.defaultView.getComputedStyle(el).fontFamily),
        monoScript: doc.defaultView.getComputedStyle(doc.querySelector('#powers [mathvariant="monospace"]')).fontFamily,
        isotope: [...doc.querySelectorAll('#nuclide mn')].map(el => {
          const base = rect(doc.querySelector('#nuclide mi'));
          return [rect(el).left < base.left, rect(el).top < base.top];
        }),
        inlineDisplay: doc.defaultView.getComputedStyle(inline).display,
        preserved: inline.querySelector('msub + mi')?.textContent === 'y',
        subscripts: [...doc.querySelectorAll('#labels msub')].map(script => script.children[1].textContent),
        vectors: [...doc.querySelectorAll('#vectors mi[mathvariant="bold"]')].map(el => {
          const style = doc.defaultView.getComputedStyle(el);
          return [el.textContent, style.textTransform, style.fontWeight, style.fontStyle, style.fontFamily.includes('New Computer Modern Math EPUB')];
        }),
        tableAlignment: [...doc.querySelectorAll('#row-align mtd')].map(el => doc.defaultView.getComputedStyle(el).textAlign),
        sumLimits: [...doc.querySelector('#limits munderover').children].map(el => rect(el).top),
        integralLimits: [...doc.querySelector('#limits msubsup').children].map(el => rect(el).left),
        accentFeature: doc.defaultView.getComputedStyle(doc.querySelector('#limits mover mi')).fontFeatureSettings,
        spanAlignment: [...doc.querySelectorAll('#spans mtd')].map(el => doc.defaultView.getComputedStyle(el).textAlign),
        columnPadding: [...doc.querySelectorAll('#vectors mtr:first-child mtd')].map((el, i) =>
          doc.defaultView.getComputedStyle(el)[i ? 'paddingInlineStart' : 'paddingInlineEnd']),
        lhsEnds: [...doc.querySelectorAll('#vectors mtd:first-child > mi')].map(el => rect(el).right),
        equalsPositions: [...doc.querySelectorAll('#vectors mtd + mtd > mo:first-child')].map(el => rect(el).left),
        svg: Boolean(block.querySelector('svg use')),
        display: doc.defaultView.getComputedStyle(block).display,
        size: parseFloat(doc.defaultView.getComputedStyle(block).fontSize),
        fractionStacked: frac && rect(frac.firstElementChild).bottom <= rect(frac.lastElementChild).top,
      };
    });
  }
  for (const mode of ['paginated', 'scrolled']) {
    if (mode === 'scrolled') await page.locator('button[aria-label="Switch to Scrolling"]').evaluate(b => b.click());
    const info = await inspect(mode);
    await checkMathFaces(page);
    assert.ok(info.fontLoaded && info.font.includes('New Computer Modern Math EPUB'));
    assert.ok(['math', 'inline math'].includes(info.inlineDisplay));
    assert.equal(info.preserved, true);
    assert.ok(info.subFonts.length && info.subFonts.every(font => font.includes('New Computer Modern Math EPUB')));
    assert.ok(info.scriptFonts.length === 4 && info.scriptFonts.every(font => font.includes('New Computer Modern Math EPUB')));
    assert.match(info.monoScript, /^"New Computer Modern Math EPUB"/);
    assert.deepEqual(info.isotope, [[false, true], [true, false], [true, true]]);
    assert.deepEqual(info.subscripts, [...labels, 'i']);
    assert.equal(info.svg, false);
    assert.deepEqual(info.headingStyle, ['normal', '400', 'none']);
    for (const gaps of info.namedGaps) {
      assert.ok(gaps.every(gap => Math.abs(gap - 3) < 0.3), `Named function gaps in mu: ${gaps}`);
    }
    assert.equal(info.fencedMargin, '0px');
    assert.equal(info.operatorGaps.length, (body.match(/data-mu=/g) ?? []).length);
    for (const { expression, actual, expected } of info.operatorGaps) {
      assert.ok(actual.every((space, i) => Math.abs(space - expected[i]) < 0.3),
        `${expression} gaps in mu: expected ${expected}, got ${actual}`);
    }
    assert.deepEqual(info.scrollEnds, [true, true]);
    {
      const [width, clientWidth, height, clientHeight, overflowY] = info.setBox;
      assert.deepEqual([width, height, overflowY], [clientWidth, clientHeight, 'hidden']);
    }
    assert.ok(info.aligned);
    assert.ok(info.captionMatches);
    assert.ok(info.wrappedNumber);
    {
      const [a, b, c, d] = info.deep;
      assert.equal(a, info.sizes.variable);
      assert.equal(b, info.sizes.exponent);
      assert.ok(c < b && c === d);
      assert.deepEqual(info.rules, ['200%', '50%', '0']);
      assert.deepEqual(info.compactFences, Array(4).fill('false'));
      assert.ok(info.tallFence >= 0.95);
      assert.deepEqual(info.explicitFences, ['true', 'false']);
      assert.equal(info.brace[0], "{");
      assert.ok(info.brace[1] >= 0.95);
      assert.deepEqual(info.derivative, ['d', '𝑑𝑡', 'sin', 't']);
      assert.deepEqual(info.wordSpaces, ['0.25em', '0.25em', '0.5em']);
      assert.equal(info.conditionGaps.length, 2);
      assert.ok(info.conditionGaps.every(gap => gap >= info.size * 0.24));
      const { text, inline, inlineFraction, variable, numerator, denominator, table, compact, nested, exponent } = info.sizes;
      assert.equal(variable, text);
      assert.deepEqual([numerator, denominator, table], [variable, variable, variable]);
      assert.ok(compact < table && nested < numerator && exponent < denominator);
      assert.equal(inline, text);
      assert.ok(Math.abs(inlineFraction / text - compact / variable) < 0.001);
      assert.deepEqual(info.vectors, ['𝐭', '𝐍', '𝐥'].map(letter => [letter, 'none', '400', 'normal', true]));
      assert.deepEqual(info.tableAlignment, ['left', 'center']);
      const [sum, lower, upper] = info.sumLimits;
      assert.ok(upper < sum && sum < lower);
      const [integral, sub, sup] = info.integralLimits;
      assert.ok(sub > integral && sup > integral);
      assert.ok(info.accentFeature.includes('dtls'));
      assert.deepEqual(info.spanAlignment, ['right', 'center', 'left', 'right', 'left']);
      assert.deepEqual(info.columnPadding, ['0px', '0px']);
      assert.equal(info.lhsEnds.length, 2);
      assert.ok(Math.abs(info.lhsEnds[0] - info.lhsEnds[1]) < 1);
      assert.equal(info.equalsPositions.length, 2);
      assert.ok(Math.abs(info.equalsPositions[0] - info.equalsPositions[1]) < 1);
      assert.equal(info.display, 'block math');
      assert.ok(info.fractionStacked);
      await page.locator('button[aria-label="Increase font size"]').evaluate(b => b.click());
      await page.waitForFunction(size => {
        const doc = document.querySelector('epub-view').renderer.getContents()[0].doc;
        return parseFloat(doc.defaultView.getComputedStyle(doc.getElementById('equation')).fontSize) > size
          && !document.querySelector('.reader-frame--pending');
      }, info.size);
    }
  }
  await page.close();
  console.log('New Computer Modern MathML passed in paginated and scrolled modes.');
} finally {
  await browser.close();
}
