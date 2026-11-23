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
     <item id="b" href="b.css" media-type="text/css"/>
    </manifest>
    <spine><itemref idref="missing"/><itemref id="kept" idref="chapter"/></spine>
   </package>`],
   ['chapter.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head>
    <link rel="stylesheet" href="a.css"/><link rel="stylesheet" href="b.css"/>
   </head><body><p id="sample">Original text</p><script>throw new Error('inert')</script></body></html>`],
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
  sectionCount: 1, hrefIndex: 0, cfiIndex: 0, text: 'Original text', hasScript: false, normalizedCss: true,
  originalFileInvalidated: true, chapterAfterWrite: 'Original text', note: 'edited',
 });
 const fixed = await page.evaluate(async () => {
  const { FixedRenderer } = await import('/app/renderer/fixed/fixed-renderer.ts');
  const renderer = new FixedRenderer();
  renderer.style.cssText = 'width:400px;height:600px';
  document.body.append(renderer);
  const url = URL.createObjectURL(new Blob(['<meta name="viewport" content="width=600,height=900"><p>Fixed</p>'], { type: 'text/html' }));
  const released = [0, 0, 0, 0];
  const sections = ['center', 'center', 'left', 'right'].map((pageSpread, index) => ({
   pageSpread, load: () => url, unload: () => released[index]++,
  }));
  renderer.open({ sections });
  let index;
  renderer.addEventListener('relocate', event => index = event.detail.index);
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
   await renderer.next();
   const pages = [index];
   await renderer.next();
   pages.push(index);
   await renderer.next();
   pages.push(index);
   return { rejected, kept, pages, atEnd: renderer.atEnd, released };
  } finally {
   renderer.destroy();
   renderer.remove();
   URL.revokeObjectURL(url);
  }
 });
 assert.deepEqual(fixed, { rejected: true, kept: true, pages: [1, 2, 3], atEnd: true, released: [1, 2, 1, 1] });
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
  view.destroy();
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
  return {cancelledCrossingStable,manualScrollWins,resizeStable,landed,moved,before,scrolled,restored,chapter,rightSelectionStable,staleSelectionStable,activeSelectionMoves,events:events.length};
 });
 console.log(result);
 assert.equal(result.cancelledCrossingStable,true);
 assert.equal(result.manualScrollWins,true);
 assert.equal(result.resizeStable,true);
 assert.equal(result.landed,1); assert.equal(result.moved,true); assert.equal(result.chapter,2);
 assert.equal(result.rightSelectionStable,true); assert.equal(result.staleSelectionStable,true); assert.equal(result.activeSelectionMoves,true);
 assert.equal(result.scrolled,result.before); assert.equal(result.restored,result.before);
} finally { await browser.close(); }
