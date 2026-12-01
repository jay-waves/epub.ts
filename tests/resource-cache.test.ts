import assert from "node:assert/strict";
import test from "node:test";

import { ResourceCache } from "../app/epub/resource-cache.ts";

test("a concurrent trim preserves a pending section and its dependency tree", async () => {
  const cache = new ResourceCache({ maxBytes: 1, targetBytes: 0 });
  try {
    const gate = Promise.withResolvers<void>();
    const child = cache.add("cover", new Blob(["cover"]), "chapter");
    const chapter = cache.acquire("chapter", async () => {
      const url = cache.add("chapter", new Blob(["chapter"]));
      await gate.promise;
      return url;
    });
    await cache.acquire("other", async () => cache.add("other", new Blob(["other"])));
    gate.resolve();
    const url = await chapter;
    assert.ok(url);
    assert.equal(await (await fetch(url)).text(), "chapter");
    assert.equal(await (await fetch(child)).text(), "cover");
    cache.release("chapter");
    assert.equal(cache.get("chapter"), null);
    assert.equal(cache.get("cover"), null);
  } finally {
    cache.clear();
  }
});

test("an unsuccessful section load releases only its own reservation", async () => {
  const cache = new ResourceCache({ maxBytes: 1, targetBytes: 0 });
  try {
    const url = await cache.acquire("chapter", async () => cache.add("chapter", new Blob(["chapter"])));
    await assert.rejects(cache.acquire("chapter", async () => { throw Error("read failed"); }));
    assert.equal(await cache.acquire("chapter", async () => null), null);
    assert.equal(cache.get("chapter"), url);
    cache.release("chapter");
    assert.equal(cache.get("chapter"), null);
  } finally {
    cache.clear();
  }
});
