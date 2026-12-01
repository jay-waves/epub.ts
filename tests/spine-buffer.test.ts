import assert from "node:assert/strict";
import test from "node:test";
import { SpineBuffer } from "../app/renderer/shared/spine-state.ts";

test("clearing the buffer rejects and disposes a late load", async () => {
  const pending = Promise.withResolvers<{ extent: number }>();
  const disposed: number[] = [];
  const buffer = new SpineBuffer({
    create: () => pending.promise,
    destroy: index => { disposed.push(index); },
    getExtent: view => view.extent,
  });
  const loading = buffer.prepare(2);
  buffer.clear();
  pending.resolve({ extent: 100 });
  await assert.rejects(loading, (error: DOMException) => error.name === "AbortError");
  assert.deepEqual(buffer.entries, []);
  assert.deepEqual(disposed, [2]);
});

test("a stale change cannot partially remove committed sections", async () => {
  const buffer = new SpineBuffer({
    create: async () => ({ extent: 100 }),
    destroy: () => {},
    getExtent: view => view.extent,
  });
  const first = await buffer.prepare(0);
  buffer.commit(buffer.changeFor([first]));
  const next = await buffer.prepare(1);
  const stale = { ...buffer.changeFor([next]), removed: [first] };
  buffer.commit(buffer.changeFor([next]));
  assert.throws(() => buffer.commit(stale), (error: DOMException) => error.name === "AbortError");
  assert.deepEqual(buffer.entries.map(entry => entry.index), [0, 1]);
});

test("concurrent requests share one staged section until commit", async () => {
  let loads = 0;
  const buffer = new SpineBuffer({
    create: async () => { loads += 1; return { extent: 100 }; },
    destroy: () => {},
    getExtent: view => view.extent,
  });
  const [a, b] = await Promise.all([buffer.prepare(0), buffer.prepare(0)]);
  assert.equal(a, b);
  assert.equal(loads, 1);
  assert.equal(buffer.entries.length, 0);
  buffer.commit(buffer.changeFor([a]));
  assert.equal(await buffer.prepare(0), a);
});

test("a replacement preserves its prepared frame while releasing the old window and pending loads", async () => {
  const gate = Promise.withResolvers<void>();
  const disposed: number[] = [];
  let pendingSignal: AbortSignal | undefined;
  const buffer = new SpineBuffer({
    create: async (index, signal) => {
      if (index === 2) { pendingSignal = signal; await gate.promise; }
      return { extent: 100 };
    },
    getExtent: view => view.extent,
    destroy: index => { disposed.push(index); },
  });
  buffer.commit(buffer.changeFor([await buffer.prepare(0)]));
  const pending = buffer.prepare(2);
  const replacement = await buffer.prepare(5);
  assert.equal(buffer.first?.index, 0);
  buffer.clear(replacement);
  buffer.commit(buffer.changeFor([replacement]));
  assert.equal(buffer.first, replacement);
  assert.ok(pendingSignal?.aborted);
  gate.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(disposed, [0, 2]);
});

test("prefetch stops at a direction change without blocking the other side", async () => {
  const visited: number[] = [];
  const buffer = new SpineBuffer({
    create: async (index) => { visited.push(index); return { index, extent: 100 }; },
    getExtent: view => view.extent,
    destroy() {},
  });
  buffer.commit(buffer.changeFor([await buffer.prepare(4)]));
  const change = await buffer.reconcile({
    activeIndex: 4,
    adjacent: (index, direction) => index + direction,
    canJoin: view => view.index >= 4,
    maxLoadsPerDirection: 2,
    viewportSize: 200, viewportStart: 0, viewportEnd: 200,
  });
  assert.deepEqual(visited.sort(), [3, 4, 5, 6]);
  assert.deepEqual(change.added.map(entry => entry.index), [5, 6]);
  assert.ok(change.needsMore);
});
