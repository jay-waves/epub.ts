import assert from "node:assert/strict";
import test from "node:test";

import { getFrameGeometry, getLayoutGap, toDocumentPoint, toViewportPoint } from "../app/renderer/shared/flow-geometry.ts";

test("equalizes a percentage column gap with outer padding", () => {
  assert.equal(getLayoutGap("10%", 900), 100);
  assert.ok(Math.abs(getLayoutGap("2.5%", 780) - 20) < Number.EPSILON * 100);
});

test("scaled frame projections round-trip between chapter and shell coordinates", () => {
  const frameElement = {
    offsetWidth: 800, offsetHeight: 600,
    getBoundingClientRect: () => ({ left: -75, top: 30, width: 400, height: 450 }),
  };
  const frame = getFrameGeometry({ defaultView: { frameElement } } as unknown as Document);
  const content = { x: 400, y: 100 };
  const viewport = toViewportPoint(frame, content);
  assert.deepEqual(viewport, { x: 125, y: 105 });
  assert.deepEqual(toDocumentPoint(frame, viewport), content);
  assert.deepEqual(toViewportPoint(undefined, content), content);
});
