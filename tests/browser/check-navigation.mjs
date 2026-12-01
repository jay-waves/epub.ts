import { chromium } from '/home/jay-waves/.local/lib/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { ZipFile } from 'yazl';
const browser = await chromium.launch({channel:'chrome'});
try {
 const page = await browser.newPage();
 await page.goto(process.env.EPUB_TEST_URL ?? 'http://127.0.0.1:5173');
 const fixture = [
   ['META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
   ['book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title></metadata>
    <manifest>
     <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
     <item id="a" href="a.css" media-type="text/css"/>
     <item id="icon" href="icon.svg" media-type="image/svg+xml"/>
     <item id="b" href="b.css" media-type="text/css"/>
    </manifest>
    <spine><itemref idref="missing"/><itemref id="kept" idref="chapter"/></spine>
   </package>`],
   ['chapter.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head>
    <link rel="stylesheet" href="a.css"/><link rel="stylesheet" href="b.css"/>
   </head><body><svg xmlns="http://www.w3.org/2000/svg">
    <use href="icon.svg#shape"/><a href="chapter.xhtml#sample">Link</a>
   </svg><p id="sample" style="background:URL(icon.svg#shape)">Original text</p><i style="color: red"/><script>throw new Error('inert')</script></body></html>`],
   ['icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"><g id="shape"/></svg>'],
   ['a.css', '@import "b.css"; p {-epub-hyphens: auto}'],
   ['b.css', '@import "a.css"; @import "b.css";'],
 ];
 const zip = new ZipFile();
 zip.addBuffer(Buffer.from('application/epub+zip'), 'mimetype', { compress: false });
 for (const [name, content] of fixture) zip.addBuffer(Buffer.from(content), name);
 zip.end();
 const chunks = [];
 for await (const chunk of zip.outputStream) chunks.push(chunk);
 const publication = await page.evaluate(async bytes => {
  const { openEpub } = await import('/app/epub/book.ts');
  const { readEmbeddedAnnotations } = await import('/app/epub/annotation.ts');
  const { Navigation } = await import('/app/reader/navigation.ts');
  const { normalizePublicationCss } = await import('/app/typography/normalization.ts');
  const directory = await navigator.storage.getDirectory();
  const handle = await directory.getFileHandle('navigation-test.epub', { create: true });
  const write = async data => {
   const writable = await handle.createWritable();
   await writable.write(data);
   await writable.close();
  };
  await write(Uint8Array.from(bytes));
  const input = await handle.getFile();
  const { book, annotatedCopy } = await openEpub(input, normalizePublicationCss);
  try {
   const section = book.sections[0];
   const source = await section.createDocument();
   const range = source.createRange();
   range.selectNodeContents(source.getElementById('sample'));
   const navigation = new Navigation(book);
   const target = navigation.resolve(navigation.cfi(0, range));
   const documentUrl = await Promise.race([
    section.load(),
    new Promise((_, reject) => setTimeout(() => reject(Error('Cyclic stylesheets stalled the section')), 3000)),
   ]);
   const content = await (await fetch(documentUrl)).text();
   const rendered = new DOMParser().parseFromString(content, 'application/xhtml+xml');
   const svgReference = rendered.querySelector('use').getAttribute('href');
   const embeddedSvg = await (await fetch(svgReference)).text();
   const css = await (await fetch(rendered.querySelector('link').getAttribute('href'))).text();
   const highlight = { id: 'one', color: 'auto', value: navigation.cfi(0, range), createdAt: 1, updatedAt: 1 };
   await write(await annotatedCopy([highlight], true));
   const firstChapter = await section.createDocument();
   await write(await annotatedCopy([{ ...highlight, note: 'edited', updatedAt: 2 }], true));
   const saved = await openEpub(await handle.getFile(), normalizePublicationCss);
   const note = (await readEmbeddedAnnotations(saved.book))[0].note;
   await saved.book.destroy();
   return {
    sectionCount: book.sections.length,
    hrefIndex: book.resolveHref('chapter.xhtml#sample')?.index,
    cfiIndex: target?.index,
    text: target?.anchor(source).toString(),
    svgReference: svgReference.startsWith('blob:') && svgReference.endsWith('#shape')
     && embeddedSvg.includes('id="shape"'),
    svgLink: rendered.querySelector('svg a').getAttribute('href'),
    inlineStyles: rendered.getElementById('sample').getAttribute('style') === 'background:url("' + svgReference + '")'
     && rendered.querySelector('i').getAttribute('style') === 'color: red',
    hasScript: Boolean(rendered.querySelector('script')),
    originalFileInvalidated: await input.text().then(() => false, failure => failure.name === 'NotReadableError'),
    chapterAfterWrite: firstChapter.getElementById('sample').textContent,
    note,
    normalizedCss: css.includes('hyphens: auto') && !css.includes('-epub-hyphens'),
   };
  } finally {
   await book.destroy();
   await directory.removeEntry('navigation-test.epub');
  }
 }, [...Buffer.concat(chunks)]);
 assert.deepEqual(publication, {
  svgReference: true, inlineStyles: true, svgLink: 'chapter.xhtml#sample',
  sectionCount: 1, hrefIndex: 0, cfiIndex: 0, text: 'Original text', hasScript: false, normalizedCss: true,
  originalFileInvalidated: true, chapterAfterWrite: 'Original text', note: 'edited',
 });
 const vertical = await page.evaluate(async () => {
  const { SectionFrame } = await import('/app/renderer/shared/section-frame.ts');
  const { prepareTypography } = await import('/app/typography/index.ts');
  const html = `<!doctype html><html lang="ja"><style>html { writing-mode: vertical-rl }</style><body>${'<p>縦書き</p>'.repeat(120)}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const view = new SectionFrame({ onExpand() {} });
  const host = document.createElement('div');
  host.style.cssText = 'position:relative;width:240px;height:400px';
  host.append(view.element);
  document.body.append(host);
  try {
   await view.load(url, doc => prepareTypography(doc, {
    language: 'ar', fontQueries: [], paginated: true, reflowable: false,
    signal: new AbortController().signal,
   }), () => ({ kind: 'columns', width: 240, height: 400,
    columnCount: 1, columnStep: 400, columnWidth: 380, gap: 20, margin: 0 }));
   const iframe = view.document.defaultView.frameElement;
   return { vertical: view.direction.vertical, multiple: view.contentColumns > 1,
    width: iframe.clientWidth, heightMatchesExtent: iframe.clientHeight === view.extent,
    lang: view.document.documentElement.lang, dir: view.document.documentElement.dir };
  } finally {
   view.destroy();
   host.remove();
   URL.revokeObjectURL(url);
  }
 });
 assert.deepEqual(vertical, { vertical: true, multiple: true, width: 240,
  heightMatchesExtent: true, lang: 'ja', dir: '' });
 const windowReplacement = await page.evaluate(async () => {
  const { createRenderer } = await import('/app/renderer/renderer-factory.ts');
  const html = '<body>' + '<p>Stay on the current page.</p>'.repeat(500) + '</body>';
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  try {
   const results = [];
   for (const mode of ['paginated', 'scrolled']) {
    const renderer = await createRenderer(mode);
    renderer.style.cssText = 'width:800px;height:500px';
    document.body.append(renderer);
    let fail = true;
    let gate = Promise.withResolvers();
    let started = Promise.withResolvers();
    const pins = [0, 0, 0, 0];
    renderer.open({ sections: pins.map((_, index) => ({
     async load() {
      if (index === 3) {
       if (fail) throw Error('missing chapter');
       started.resolve();
       await gate.promise;
      }
      pins[index]++;
      return url;
     },
     unload() { pins[index]--; },
    })) });
    try {
     await renderer.goTo({ index: 0 });
     const initial = renderer.getContents()[0].doc;
     const kept = () => renderer.getContents()[0]?.doc === initial && pins[0] === 1;
     const rejected = await renderer.goTo({ index: 3 }).then(() => false, () => true);
     const failedJumpKeptPage = rejected && kept() && pins[3] === 0;
     fail = false;
     const cancelled = renderer.goTo({ index: 3 });
     await started.promise;
     renderer.cancelNavigation();
     gate.resolve();
     await cancelled;
     const cancelledJumpKeptPage = kept() && pins[3] === 0;
     gate = Promise.withResolvers();
     started = Promise.withResolvers();
     const late = renderer.goTo({ index: 3 }).catch(error => error.name);
     await started.promise;
     renderer.destroy();
     gate.resolve();
     await late;
     results.push(failedJumpKeptPage && cancelledJumpKeptPage && pins.every(count => count === 0));
    } finally {
     renderer.destroy();
     renderer.remove();
    }
   }
   return results;
  } finally {
   URL.revokeObjectURL(url);
  }
 });
 assert.deepEqual(windowReplacement, [true, true]);
 const fixed = await page.evaluate(async () => {
  const { FixedRenderer } = await import('/app/renderer/fixed/fixed-renderer.ts');
  const renderer = new FixedRenderer();
  renderer.style.cssText = 'width:400px;height:600px';
  document.body.append(renderer);
  const url = URL.createObjectURL(new Blob(['<meta name="viewport" content="width=600,height=900"><p>Fixed</p>'], { type: 'text/html' }));
  const released = [0, 0, 0, 0];
  let missing = false;
  const sections = ['center', 'center', 'left', 'right'].map((pageSpread, index) => ({
   pageSpread, load: () => missing && index === 1 ? null : url, unload: () => released[index]++,
  }));
  renderer.open({ sections });
  let index;
  renderer.addEventListener('relocate', event => index = event.detail.index);
  const published = [];
  renderer.addEventListener('section-load', ({ detail }) => {
   if (renderer.getContents().some(content => content.doc === detail.doc)) published.push(detail.index);
  });
  let rejected = false;
  let fail = true;
  renderer.beforeRenderDocument = (_doc, index) => {
   if (index === 1 && fail) throw Error('test frame failure');
  };
  try {
   await renderer.goTo({ index: 0 });
   const initial = renderer.getContents()[0].doc;
   try { await renderer.next(); } catch { rejected = true; }
   const kept = index === 0 && renderer.getContents()[0].doc === initial && released[0] === 0;
   fail = false;
   missing = true;
   let missingKept = false;
   try { await renderer.next(); } catch {
    missingKept = index === 0 && renderer.getContents()[0].doc === initial && released[0] === 0;
   }
   missing = false;
   await renderer.next();
   const pages = [index];
   await renderer.next();
   pages.push(index);
   await renderer.next();
   pages.push(index);
   return { rejected, kept, missingKept, published, pages, atEnd: renderer.atEnd, released };
  } finally {
   renderer.destroy();
   renderer.remove();
   URL.revokeObjectURL(url);
  }
 });
 assert.deepEqual(fixed, { rejected: true, kept: true, missingKept: true, published: [0, 1, 2, 3], pages: [1, 2, 3], atEnd: true, released: [1, 2, 1, 1] });
 const result = await page.evaluate(async () => {
  const { ReaderView } = await import('/app/renderer/reader-view.ts');
  const { Navigation } = await import('/app/reader/navigation.ts');
  const { parse, toRange } = await import('/app/epub/cfi.ts');
  const urls=[];
  const sections=Array.from({length:3},(_,index)=>{
   const html=`<!doctype html><html><body>${Array.from({length:120},(_,n)=>`<p id="p${n}">Chapter ${index} paragraph ${n}. ${'Reading pipeline text. '.repeat(18)}</p>`).join('')}</body></html>`;
   const url=URL.createObjectURL(new Blob([html],{type:'text/html'})); urls.push(url);
   return {id:`s${index}`,cfi:`epubcfi(/6/${(index+1)*2})`,size:html.length,load:async()=>url,unload(){},createDocument:async()=>new DOMParser().parseFromString(html,'text/html'),resolveHref:x=>x};
  });
  const book={
   sections,dir:'ltr',resolveHref:()=>null,splitTOCHref:href=>[href ?? ''],getTOCFragment:(doc,id)=>doc.getElementById(id),
   resolveCFI(cfi,filter) {
    const parts=parse(cfi);
    const [spine]=Array.isArray(parts)?parts:parts.parent;
    const index=sections.findIndex(section=>section.cfi===`epubcfi(/6/${spine.at(-1).index})`);
    return {index,anchor:doc=>toRange(doc,parts,filter)};
   },
  };
  const nav=new Navigation(book);
  const view=new ReaderView(); view.style.cssText='position:fixed;inset:0;display:block;background:white;';
  document.body.replaceChildren(view);
  view.enhanceRenderedDocument = (doc, _index, _signal, mode) => {
   doc.documentElement.dataset.preparedMode = mode;
  };
  const observedModes = [];
  view.observeContent(({doc}) => {
   observedModes.push([view.renderMode, doc.documentElement.dataset.preparedMode]);
  }, new AbortController().signal);
  await view.open(book,nav); nav.attach(view.renderer);
  let last; const events=[]; view.addEventListener('relocate',e=>{last=e.detail; events.push({index:last.index,fraction:last.fraction,reason:last.reason});});
  await nav.go({index:1,anchor:doc=>doc.getElementById('p50')});
  const landed=last.index;
  const initial=nav.location(last).cfi;
  await nav.nextPage(); const moved=nav.location(last).cfi!==initial;
  const beforeResize=nav.location(last).cfi;
  view.style.width='750px';
  await new Promise(resolve=>setTimeout(resolve,150));
  const resizeStable=nav.location(last).cfi===beforeResize;
  const before=nav.location(last).cfi;
  const originalRenderer = view.renderer;
  const prepare = view.enhanceRenderedDocument;
  view.enhanceRenderedDocument = (doc, index, signal, mode) => {
   if (mode === 'scrolled') throw Error('Cannot prepare the replacement document');
   return prepare(doc, index, signal, mode);
  };
  const { applyReaderLayoutMode } = await import('/app/reader/settings.ts');
  const { readerSettings } = await import('/app/reader/model.ts');
  const rejectedSwitch = await applyReaderLayoutMode('scrolled', { view })
   .then(() => false, () => true);
  const preservedAfterFailure = rejectedSwitch && view.renderer === originalRenderer
   && readerSettings.layoutMode === 'paginated' && nav.location(last).cfi === before;
  view.enhanceRenderedDocument = prepare;
  await view.setRenderMode('scrolled'); const scrolled=nav.location(last).cfi;
  await view.setRenderMode('paginated'); const restored=nav.location(last).cfi;
  await nav.go({index:2}); const chapter=last.index;
  const doc=view.renderer.getContents().find(item=>item.index===2).doc;
  const win=doc.defaultView;
  const pointer=(type,button=0)=>doc.dispatchEvent(new win.PointerEvent(type,{button,isPrimary:true,pointerId:1}));
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const selectFar=()=>{
   const range=doc.createRange(); range.selectNodeContents(doc.getElementById('p90'));
   doc.getSelection().removeAllRanges(); doc.getSelection().addRange(range);
   doc.dispatchEvent(new win.Event('selectionchange'));
  };
  // Let initial resize/cache notifications settle before counting page commits.
  await wait(100);
  const pageCount=()=>events.filter(event=>event.reason==='page').length;
  const startPages=pageCount();
  pointer('pointerdown',2); selectFar(); await wait(750); pointer('pointerup',2);
  const rightSelectionStable=pageCount()===startPages;
  pointer('pointerdown'); selectFar(); await wait(20); pointer('pointerup');
  pointer('pointerdown'); await wait(750); pointer('pointerup');
  const staleSelectionStable=pageCount()===startPages;
  pointer('pointerdown'); selectFar(); await wait(800); pointer('pointerup');
  const activeSelectionMoves=pageCount()>startPages;
  await view.setRenderMode('scrolled');
  view.renderer.setAttribute('animated','');
  const animation=nav.nextPage();
  await wait(70);
  view.renderer.panBy(-80,-80);
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const manualCfi=nav.location(last).cfi;
  await animation; await wait(100);
  const manualScrollWins=nav.location(last).cfi===manualCfi;
  let preparing;
  const preparationStarted = new Promise(resolve => preparing = resolve);
  let candidateSignal;
  view.enhanceRenderedDocument = (_doc, _index, signal, mode) => {
   if (mode !== 'paginated') return;
   candidateSignal = signal;
   preparing();
   return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  };
  const pendingSwitch = view.setRenderMode('paginated').then(() => false, error => error.name === 'AbortError');
  await preparationStarted;
  view.destroy();
  const destroyedReplacement = candidateSignal.aborted && await pendingSwitch;
  const preparedForOwnMode = observedModes.some(([mode]) => mode === 'scrolled')
   && observedModes.every(([mode, prepared]) => mode === prepared);
  const cancelView=new ReaderView();
  cancelView.style.cssText='position:fixed;inset:0;display:block';
  document.body.replaceChildren(cancelView);
  let releaseLoad;
  const loadGate=new Promise(resolve=>releaseLoad=resolve);
  const cancelBook={...book,sections:sections.slice(0,2).map((section,index)=>({
   ...section,load:async()=>{if(index===1) await loadGate; return section.load();},
  }))};
  const cancelNav=new Navigation(cancelBook);
  await cancelView.open(cancelBook,cancelNav); cancelNav.attach(cancelView.renderer);
  const cancelEvents=[];
  cancelView.addEventListener('relocate',event=>cancelEvents.push(event.detail));
  await cancelNav.go({index:0,anchor:{kind:'fraction',fraction:1}});
  const crossing=cancelNav.nextPage();
  await wait(50);
  cancelView.renderer.cancelNavigation();
  const cancelCount=cancelEvents.filter(event=>event.reason==='page').length;
  releaseLoad(); await crossing; await wait(150);
  const cancelledCrossingStable=cancelEvents.filter(event=>event.reason==='page').length===cancelCount;
  cancelView.destroy(); urls.forEach(URL.revokeObjectURL);
  return {preservedAfterFailure,destroyedReplacement,preparedForOwnMode,cancelledCrossingStable,manualScrollWins,resizeStable,landed,moved,before,scrolled,restored,chapter,rightSelectionStable,staleSelectionStable,activeSelectionMoves,events:events.length};
 });
 console.log(result);
 assert.equal(result.preservedAfterFailure,true);
 assert.equal(result.destroyedReplacement,true);
 assert.equal(result.preparedForOwnMode,true);
 assert.equal(result.cancelledCrossingStable,true);
 assert.equal(result.manualScrollWins,true);
 assert.equal(result.resizeStable,true);
 assert.equal(result.landed,1); assert.equal(result.moved,true); assert.equal(result.chapter,2);
 assert.equal(result.rightSelectionStable,true); assert.equal(result.staleSelectionStable,true); assert.equal(result.activeSelectionMoves,true);
 assert.equal(result.scrolled,result.before); assert.equal(result.restored,result.before);
} finally { await browser.close(); }
