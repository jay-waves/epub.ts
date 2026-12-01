import { consumeReaderEvent, eventTargetElement, resolveReaderPointerIntent } from "./interaction-arbiter";

type MediumZoomFactory = typeof import("medium-zoom").default;
type MediumZoomInstance = ReturnType<MediumZoomFactory>;

let mediumZoomReady: Promise<MediumZoomFactory> | null = null;
let readerImageZoom: MediumZoomInstance | null = null;
let zoomOpening: ReturnType<MediumZoomInstance["open"]> | undefined;
let activeZoomProxy: HTMLImageElement | null = null;
let imageZoomRunId = 0;
let disposed = false;
const IMAGE_ZOOM_MARGIN = 28;
const MIN_ZOOMED_IMAGE_LONG_EDGE = 320;

/** Binds zoom behavior after the renderer has laid out and published a section. */
export function bindImageInteractions(doc: Document, signal: AbortSignal) {
  doc.addEventListener("click", handleReaderImageClick, { signal });
}

function ensureMediumZoom() {
  mediumZoomReady ??= import("medium-zoom").then((module) => module.default);
  return mediumZoomReady;
}

async function ensureReaderImageZoom() {
  const mediumZoom = await ensureMediumZoom();
  if (disposed) return null;
  if (readerImageZoom) return readerImageZoom;
  readerImageZoom = mediumZoom({
    background: "color-mix(in srgb, var(--reader-chrome-bg, #fffefd) 72%, rgb(15 23 42) 28%)",
    margin: IMAGE_ZOOM_MARGIN,
    scrollOffset: 24,
  });
  readerImageZoom.on("closed", handleImageZoomClosed);
  return readerImageZoom;
}

function handleImageZoomClosed(event: Event) {
  const proxy = event.target;
  if (!(proxy instanceof HTMLImageElement)) return;
  // medium-zoom clears its active image after dispatching "closed". Detaching
  // synchronously here asks the library to close the same image again.
  queueMicrotask(() => {
    if (readerImageZoom) removeZoomProxy(readerImageZoom, proxy);
    if (!activeZoomProxy) document.body.classList.remove("reader-image-zoom-open");
  });
}

export async function closeContentOverlays() {
  ++imageZoomRunId;
  const zoom = readerImageZoom;
  const proxy = activeZoomProxy;
  if (!zoom || !proxy) {
    document.body.classList.remove("reader-image-zoom-open");
    return;
  }

  try {
    await zoomOpening;
    if (zoom.getZoomedImage() === proxy) {
      // close() can resolve immediately when a native dismissal is already
      // animating. The closed event is the actual end of either close path.
      const closed = new Promise<void>(resolve =>
        proxy.addEventListener("medium-zoom:closed", () => resolve(), { once: true }));
      await zoom.close();
      await closed;
    }
  } catch {
    // The proxy may already be detached while its document is closing.
  } finally {
    removeZoomProxy(zoom, proxy);
    if (!activeZoomProxy) document.body.classList.remove("reader-image-zoom-open");
  }
}

export async function disposeContent() {
  disposed = true;
  await closeContentOverlays();
  readerImageZoom?.off("closed", handleImageZoomClosed);
  readerImageZoom?.detach();
  readerImageZoom = null;
}

function handleReaderImageClick(event: MouseEvent) {
  const image = eventTargetElement(event.target)?.closest<HTMLImageElement>("img.reader-zoomable-image");
  if (!image || resolveReaderPointerIntent(image) !== "image") return;
  consumeReaderEvent(event, "immediate");
  image.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  if (document.body.classList.contains("reader-image-zoom-open")) return;
  document.body.classList.add("reader-image-zoom-open");
  const runId = ++imageZoomRunId;
  void openReaderImageZoom(image, runId).catch((error) => {
    console.warn("Failed to open reader image zoom.", error);
  }).finally(() => {
    if (runId === imageZoomRunId && !activeZoomProxy) document.body.classList.remove("reader-image-zoom-open");
  });
}

async function openReaderImageZoom(image: HTMLImageElement, runId: number) {
  const zoom = await ensureReaderImageZoom();
  if (!zoom || runId !== imageZoomRunId || !image.isConnected) return;
  const proxy = createReaderImageZoomProxy(image);
  if (!proxy) return;

  activeZoomProxy = proxy;
  document.body.appendChild(proxy);
  zoom.attach(proxy);
  try {
    await ensureImageReady(proxy);
    if (runId !== imageZoomRunId) {
      removeZoomProxy(zoom, proxy);
      return;
    }
    const opening = zoom.open({ target: proxy });
    zoomOpening = opening;
    try {
      await opening;
    } finally {
      if (zoomOpening === opening) zoomOpening = undefined;
    }
    if (runId !== imageZoomRunId || activeZoomProxy !== proxy) return;
    enlargeSmallZoomedImage(document.querySelector<HTMLElement>(".medium-zoom-image--opened"));
  } catch (error) {
    removeZoomProxy(zoom, proxy);
    throw error;
  }
}

function removeZoomProxy(zoom: MediumZoomInstance, proxy: HTMLImageElement) {
  if (activeZoomProxy !== proxy) return;
  activeZoomProxy = null;
  try {
    zoom.detach(proxy);
  } catch {
    // A concurrent close may already have detached the proxy.
  }
  proxy.remove();
}

function enlargeSmallZoomedImage(image: HTMLElement | null) {
  if (!image) return;

  const bounds = image.getBoundingClientRect();
  const longEdge = Math.max(bounds.width, bounds.height);
  if (!bounds.width || !bounds.height || longEdge >= MIN_ZOOMED_IMAGE_LONG_EDGE) return;

  const availableWidth = document.documentElement.clientWidth - IMAGE_ZOOM_MARGIN * 2;
  const availableHeight = document.documentElement.clientHeight - IMAGE_ZOOM_MARGIN * 2;
  const minimumScale = MIN_ZOOMED_IMAGE_LONG_EDGE / longEdge;
  const viewportScale = Math.min(
    availableWidth / bounds.width,
    availableHeight / bounds.height,
  );
  const scale = Math.min(minimumScale, viewportScale);
  if (scale <= 1) return;

  image.style.transform = `${image.style.transform} scale(${scale})`;
}

function createReaderImageZoomProxy(image: HTMLImageElement) {
  const frameElement = image.ownerDocument.defaultView?.frameElement;
  if (!(frameElement instanceof Element)) return null;

  const imageRect = image.getBoundingClientRect();
  const frameRect = frameElement.getBoundingClientRect();
  const proxy = document.createElement("img");
  proxy.src = image.currentSrc || image.src;
  proxy.alt = image.alt;
  proxy.decoding = "async";
  proxy.className = "reader-image-zoom-proxy";
  const imageStyle = getComputedStyle(image);
  Object.assign(proxy.style, {
    position: "fixed",
    top: `${frameRect.top + imageRect.top}px`,
    left: `${frameRect.left + imageRect.left}px`,
    width: `${imageRect.width}px`,
    height: `${imageRect.height}px`,
    maxWidth: "none",
    maxInlineSize: "none",
    pointerEvents: "none",
    margin: "0",
    zIndex: "2147483646",
    borderRadius: imageStyle.borderRadius,
    objectFit: imageStyle.objectFit || "contain",
  });
  return proxy;
}

async function ensureImageReady(image: HTMLImageElement) {
  if (image.complete && image.naturalWidth > 0 && image.naturalHeight > 0) return;
  await image.decode();
}
