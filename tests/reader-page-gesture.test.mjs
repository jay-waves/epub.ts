import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.includes('/app/reader/') && url.endsWith('.ts')) {
      return { format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)
      ? `${specifier}.ts` : specifier, context);
  },
});
const { createViewerInput } = await import('../app/reader/input.ts');
const { overlayInput } = await import('../app/reader/overlay-input.ts');
hooks.deregister();

function fixture(t) {
  const commands = [];
  class ReaderElement extends EventTarget {
    nodeType = 1;
    attributes = new Map();
    captured = null;
    isConnected = true;
    closest() { return null; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    setPointerCapture(id) { this.captured = id; }
    hasPointerCapture(id) { return this.captured === id; }
    releasePointerCapture() { this.captured = null; }
  }
  const createDocument = () => {
    const doc = new EventTarget();
    doc.defaultView = new EventTarget();
    doc.defaultView.getSelection = () => ({ isCollapsed: true });
    doc.documentElement = new ReaderElement();
    doc.head = { append() {} };
    doc.createElement = () => ({ textContent: '', remove() {} });
    return doc;
  };
  const shell = createDocument();
  Object.assign(shell.defaultView, { setTimeout, clearTimeout });
  const chapter = createDocument();
  const previous = new Map();
  for (const [key, value] of Object.entries({ document: shell, window: shell.defaultView, Node: { ELEMENT_NODE: 1 } })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const view = new ReaderElement();
  view.ownerDocument = shell;
  view.style = { touchAction: '', removeProperty() {} };
  view.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400, bottom: 400 });
  view.book = { dir: 'ltr' };
  view.observeContent = (bind, signal) => bind({ doc: chapter, index: 0 }, signal);
  view.contains = (target) => target === view;
  let flow = 'paginated';
  const input = createViewerInput({
    getView: () => view, getNavigation: () => null, getFlow: () => flow,
    canTurnPage: () => true, onChapterBoundary() {}, onScrollEdge() {},
    dispatchCommand: (command) => commands.push(command), dispatchProgressReturn() {},
    dispatchProgressSeek() {}, dispatchSettings() {},
  });
  input.bindReaderView(view);
  t.after(() => {
    input.destroy();
    overlayInput.capture(new Event('pointerdown'));
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const emit = (doc, type, extra = {}, receiver = doc.defaultView) => {
    const target = doc === shell ? view : new ReaderElement();
    target.ownerDocument = doc;
    const event = new Event(type, { cancelable: true });
    for (const [key, value] of Object.entries({
      target, pointerType: 'mouse', pointerId: 1, button: 2, buttons: 2,
      clientX: 200, clientY: 200, ...extra,
    })) Object.defineProperty(event, key, { value });
    receiver.dispatchEvent(event);
    return event;
  };
  return { commands, shell, chapter, view, emit, setFlow: (value) => { flow = value; } };
}

test('shell and cross-realm chapter gestures turn one page, respect RTL, and work in scrolled mode', (t) => {
  const f = fixture(t);
  const drag = (doc, position) => {
    f.emit(doc, 'pointerdown');
    assert.equal(overlayInput.locked, false);
    f.emit(doc, 'pointermove', position);
    assert.equal(doc.documentElement.attributes.get('data-reader-page-grabbing'), 'true');
    f.emit(doc, 'pointerup', { ...position, buttons: 0 });
    assert.equal(doc.documentElement.attributes.size, 0);
    f.emit(doc, 'mouseup', { ...position, buttons: 0 });
    assert.equal(f.emit(doc, 'contextmenu').defaultPrevented, true);
  };
  drag(f.shell, { clientX: 150 });
  drag(f.chapter, { clientY: 150 });
  f.view.book.dir = 'rtl';
  drag(f.chapter, { clientX: 150 });
  drag(f.chapter, { clientX: 250 });
  f.setFlow('scrolled');
  drag(f.chapter, { clientY: 250 });
  assert.deepEqual(f.commands, ['paginate-next', 'paginate-next', 'paginate-previous', 'paginate-next', 'paginate-previous']);
});

test('quick right clicks preserve menu triggers; opening an overlay cancels held gestures', (t) => {
  const f = fixture(t);
  for (let i = 0; i < 3; i++) {
    f.emit(f.chapter, 'pointerdown');
    assert.equal(f.chapter.documentElement.attributes.size, 0);
    f.emit(f.chapter, 'pointerup', { buttons: 0 });
    assert.equal(f.emit(f.chapter, 'contextmenu').defaultPrevented, false);
    assert.equal(overlayInput.locked, true);
  }
  f.emit(f.chapter, 'pointerdown');
  f.emit(f.chapter, 'pointermove', { clientX: 150 });
  const close = overlayInput.register({ contains: () => true, dismiss() {} });
  assert.equal(f.chapter.documentElement.attributes.size, 0);
  close();
  f.emit(f.chapter, 'pointerup', { clientX: 150, buttons: 0 });
  assert.deepEqual(f.commands, []);
});

test('selected text keeps right clicks and drags out of page navigation in shell and chapters', (t) => {
  const f = fixture(t);
  for (const doc of [f.shell, f.chapter]) {
    doc.defaultView.getSelection = () => ({ isCollapsed: false });
    assert.equal(f.emit(doc, 'pointerdown').defaultPrevented, false);
    f.emit(doc, 'pointermove', { clientX: 100 });
    f.emit(doc, 'pointerup', { clientX: 100, buttons: 0 });
    assert.equal(doc.documentElement.attributes.size, 0);
    assert.equal(f.emit(doc, 'contextmenu').defaultPrevented, false);
    assert.deepEqual(f.commands, []);
  }
});

test('a fixed page tap uses its displayed scale and frame offset', (t) => {
  const f = fixture(t);
  f.view.renderer = { mode: 'fixed' };
  f.chapter.defaultView.frameElement = {
    offsetWidth: 1200, offsetHeight: 800,
    getBoundingClientRect: () => ({ left: 10, top: 0, width: 600, height: 400 }),
  };
  f.emit(f.chapter, 'click', { button: 0, clientX: 900, clientY: 300, detail: 1 }, f.chapter);
  assert.deepEqual(f.commands, ['step-right']);
});

test('a direct drag follows the layout axis and blur cancels its release', (t) => {
  const f = fixture(t);
  const moves = [];
  f.view.renderer = {
    mode: 'paginated', scrollProp: 'scrollTop',
    panBy: (...delta) => moves.push(delta), settle: () => moves.push('settled'),
  };
  const touch = { pointerType: 'pen', isPrimary: true, button: 0 };
  f.emit(f.chapter, 'pointerdown', touch, f.chapter);
  f.emit(f.chapter, 'pointermove', { ...touch, clientY: 120 });
  assert.deepEqual(moves, [[-0, 80]]);
  f.emit(f.chapter, 'blur');
  f.emit(f.chapter, 'pointerup', { ...touch, clientY: 120 });
  assert.deepEqual(moves, [[-0, 80], 'settled']);
});

test('browser shortcuts and composing keys do not dispatch reading commands', (t) => {
  const f = fixture(t);
  for (const extra of [{ key: 'l', ctrlKey: true }, { key: 'ArrowLeft', altKey: true },
    { key: 't', metaKey: true }, { key: 'j', isComposing: true }]) {
    assert.equal(f.emit(f.chapter, 'keydown', extra, f.chapter).defaultPrevented, false);
  }
  f.emit(f.chapter, 'keydown', { key: 'l' }, f.chapter);
  assert.deepEqual(f.commands, ['step-right']);
});
