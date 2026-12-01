import assert from 'node:assert/strict';
import { chromium } from '/home/jay-waves/.local/lib/node_modules/playwright/index.mjs';
import { ZipFile } from 'yazl';

const zip = new ZipFile();
const math = 'http://www.w3.org/1998/Math/MathML';
const body = `<p>Inline <math xmlns="${math}"><msub><mi>x</mi><mi mathvariant="normal">i</mi></msub><mi>y</mi></math>.</p>
  <math xmlns="${math}" display="block" id="equation"><mrow><mo>(</mo><mfrac><mi>a</mi><mi>b</mi></mfrac><mo>)</mo><mo>=</mo>
  <mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr><mtr><mtd><mn>3</mn></mtd><mtd><mn>4</mn></mtd></mtr></mtable></mrow></math>`;
for (const [name, contents] of Object.entries({
  'mimetype': 'application/epub+zip',
  'META-INF/container.xml': '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'book.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Math test</dc:title></metadata><manifest><item href="chapter.xhtml" id="c" media-type="application/xhtml+xml" properties="mathml"/></manifest><spine><itemref idref="c"/></spine></package>',
  'chapter.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Math</title></head><body>${body}${'<p>Reading text.</p>'.repeat(140)}</body></html>`,
})) zip.addBuffer(Buffer.from(contents), name);
zip.end();
const chunks = [];
for await (const chunk of zip.outputStream) chunks.push(chunk);
const file = { buffer: Buffer.concat(chunks), name: 'math.epub', mimeType: 'application/epub+zip' };
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const legacy of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 520, height: 700 } });
    const url = new URL(process.env.EPUB_TEST_URL ?? 'http://localhost:5173');
    if (legacy) url.searchParams.set('math', 'mathjax');
    const requests = [];
    page.on('request', req => requests.push(req.url()));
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
        return {
          fontLoaded: [...doc.fonts].some(f => f.family.includes('STIX Two Math EPUB') && f.status === 'loaded'),
          font: doc.defaultView.getComputedStyle(inline).fontFamily,
          inlineDisplay: doc.defaultView.getComputedStyle(inline).display,
          preserved: inline.querySelector('msub + mi')?.textContent === 'y',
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
      assert.ok(info.fontLoaded && info.font.includes('STIX Two Math EPUB'));
      assert.ok(['math', 'inline math'].includes(info.inlineDisplay));
      assert.equal(info.preserved, true);
      assert.equal(info.svg, legacy);
      if (!legacy) {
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
    assert.equal(requests.some(url => url.includes('/mathjax-svg')), legacy);
    await page.close();
  }
  console.log('STIX MathML and MathJax SVG passed in paginated and scrolled modes.');
} finally {
  await browser.close();
}
