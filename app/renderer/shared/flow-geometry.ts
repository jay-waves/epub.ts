/** Coordinate projections shared by renderer-owned layout code. */
export type RenderMode = "paginated" | "scrolled" | "fixed";

export const supportsContinuousSpine = (bookDir: string | undefined, rtl: boolean, vertical: boolean) =>
  !vertical && !rtl && bookDir !== "rtl";

/** Makes the inner percentage gap match the renderer's outer padding. */
export function getLayoutGap(value: string, viewportSize: number) {
  const fraction = parseFloat(value) / 100;
  return fraction / (1 - fraction) * viewportSize;
}

export function getFrameGeometry(doc: Document) {
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
  if (!frame) return;
  const rect = frame.getBoundingClientRect();
  return {
    rect,
    scaleX: rect.width / Math.max(1, frame.offsetWidth),
    scaleY: rect.height / Math.max(1, frame.offsetHeight),
  };
}

type FrameGeometry = ReturnType<typeof getFrameGeometry>;
type ClientPoint = { x: number; y: number };

export function toViewportPoint(frame: FrameGeometry, point: ClientPoint): ClientPoint {
  return frame ? {
    x: frame.rect.left + point.x * frame.scaleX,
    y: frame.rect.top + point.y * frame.scaleY,
  } : point;
}

export function toDocumentPoint(frame: FrameGeometry, point: ClientPoint): ClientPoint {
  return frame && frame.scaleX && frame.scaleY ? {
    x: (point.x - frame.rect.left) / frame.scaleX,
    y: (point.y - frame.rect.top) / frame.scaleY,
  } : point;
}
