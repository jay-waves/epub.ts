import type { ReaderView } from "../renderer";
import { getFrameGeometry, toViewportPoint } from "../renderer/shared/flow-geometry";
import { claimReaderPointer, consumeReaderEvent, consumeReaderPointerClaim, resolveReaderPointerIntent } from "./interaction-arbiter";
import type { KineticScroller } from "./kinetic-scroller";
import type { StepDirection } from "./model";
import { overlayInput } from "./overlay-input";
import { PointerMotion } from "./pointer-motion";
import { getReaderTapRegion } from "./tap-region";
import type { ReaderCommand } from "./ui/model";

const TOUCH_PAN_THRESHOLD_PX = 8;
const TOUCH_LONG_PRESS_DELAY_MS = 500;
const TOUCH_AXIS_RATIO = 1.2;
// A double-click selects a word only after its second click. Keep a content
// click pending long enough for that selection to win over page turning.
const DOUBLE_CLICK_DELAY_MS = 150;

type PointerInputOptions = {
  getView: () => ReaderView | null;
  canTurnPage: () => boolean;
  eventBelongsToReader: (event: { target?: EventTarget | null }) => boolean;
  dispatchCommand: (command: ReaderCommand) => void;
  dispatchStep: (direction: StepDirection) => void;
  inertia: KineticScroller;
};

/** Owns taps, selection suppression, and direct manipulation in one document. */
export function bindPointerInput(
  target: EventTarget,
  sourceDocument: Document,
  { getView, canTurnPage, eventBelongsToReader, dispatchCommand, dispatchStep, inertia }: PointerInputOptions,
) {
  const tapRegion = (x: number, y: number) => {
    const viewport = getView()?.getBoundingClientRect();
    if (!viewport?.width || !viewport.height) return null;
    const point = toViewportPoint(getFrameGeometry(sourceDocument), { x, y });
    if (point.y < viewport.top || point.y > viewport.bottom) return null;
    return getReaderTapRegion(point.x - viewport.left, viewport.width);
  };

  type PointerSession = {
    claimEvent: PointerEvent;
    longPressTimer?: number;
    motion: PointerMotion;
    panned?: ReaderView["renderer"];
    selecting: boolean;
  };
  const events = new AbortController();
  const targetWindow = sourceDocument.defaultView ?? window;
  let session: PointerSession | null = null;
  let mouseSelection: {
    claimEvent: PointerEvent;
    startX: number;
    startY: number;
    moved: boolean;
  } | null = null;
  let suppressMouseClickTimer: number | undefined;
  let pendingMouseClick: { event: MouseEvent; region: "left" | "right" } | null = null;
  let pendingMouseClickTimer: number | undefined;
  const clearPendingMouseClick = () => {
    if (pendingMouseClickTimer !== undefined) window.clearTimeout(pendingMouseClickTimer);
    pendingMouseClickTimer = undefined;
    pendingMouseClick = null;
  };
  const turnPendingMouseClick = () => {
    const pending = pendingMouseClick;
    clearPendingMouseClick();
    if (!pending || !canTurnPage()) return;
    const selection = sourceDocument.defaultView?.getSelection();
    if (selection && !selection.isCollapsed) return;
    consumeReaderEvent(pending.event, "stop");
    dispatchStep(pending.region);
  };
  const clickHitsSelectableText = (event: MouseEvent) => {
    const { clientX: x, clientY: y } = event;
    const caret = sourceDocument.caretPositionFromPoint?.(x, y);
    const fallback = caret ? null : sourceDocument.caretRangeFromPoint?.(x, y);
    const node = caret?.offsetNode ?? fallback?.startContainer;
    const offset = caret?.offset ?? fallback?.startOffset;
    if (node?.nodeType !== Node.TEXT_NODE || offset === undefined || !node.parentElement) return false;
    if (sourceDocument.defaultView?.getComputedStyle(node.parentElement).userSelect === "none") return false;

    // The nearest caret can be at the end of a line even far into the margin.
    const text = node as Text;
    const range = sourceDocument.createRange();
    for (const start of [offset - 1, offset]) {
      if (!text.data.charAt(start).trim()) continue;
      range.setStart(text, start);
      range.setEnd(text, start + 1);
      for (const rect of range.getClientRects()) {
        if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return true;
      }
    }
    return false;
  };
  const queueMouseClick = (event: MouseEvent, region: "left" | "right") => {
    if (pendingMouseClick) turnPendingMouseClick();
    pendingMouseClick = { event, region };
    pendingMouseClickTimer = window.setTimeout(turnPendingMouseClick, DOUBLE_CLICK_DELAY_MS);
  };
  const clearClickSuppression = () => {
    if (suppressMouseClickTimer !== undefined) window.clearTimeout(suppressMouseClickTimer);
    suppressMouseClickTimer = undefined;
  };
  const suppressNextMouseClick = (delay = 0) => {
    clearClickSuppression();
    suppressMouseClickTimer = window.setTimeout(clearClickSuppression, delay);
  };
  const handleMousePointerDown = (event: PointerEvent) => {
    if (resolveReaderPointerIntent(event.target) !== "content") return;
    claimReaderPointer(event, "content");
    mouseSelection = {
      claimEvent: event,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  };
  const handleMousePointerMove = (event: PointerEvent) => {
    if (!mouseSelection || event.pointerId !== mouseSelection.claimEvent.pointerId) return;
    mouseSelection.moved ||= Math.max(
      Math.abs(event.clientX - mouseSelection.startX),
      Math.abs(event.clientY - mouseSelection.startY),
    ) >= 4;
  };
  const handleMousePointerEnd = (event: PointerEvent) => {
    if (!mouseSelection || event.pointerId !== mouseSelection.claimEvent.pointerId) return;
    const owner = consumeReaderPointerClaim(mouseSelection.claimEvent);
    if (owner !== "content" || mouseSelection.moved) suppressNextMouseClick();
    mouseSelection = null;
  };
  const clearLongPress = (current: PointerSession) => {
    if (current.longPressTimer !== undefined) window.clearTimeout(current.longPressTimer);
    current.longPressTimer = undefined;
  };
  const endPointerSession = (current: PointerSession) => {
    session = null;
    clearLongPress(current);
    return consumeReaderPointerClaim(current.claimEvent);
  };
  const mouseTurnRegion = (click: MouseEvent) => {
    if (click.button !== 0 || click.ctrlKey || click.metaKey || click.altKey || click.shiftKey
      || !eventBelongsToReader(click) || resolveReaderPointerIntent(click.target) !== "content"
      || getView()?.renderer?.mode === "scrolled") return;
    const region = tapRegion(click.clientX, click.clientY);
    if (region === "left" || region === "right") return region;
  };
  const handleMouseClick = (event: Event) => {
    const click = event as MouseEvent;
    const region = mouseTurnRegion(click);
    if (!region) return;
    if (suppressMouseClickTimer !== undefined) {
      clearClickSuppression();
      clearPendingMouseClick();
      return;
    }
    if (!canTurnPage()) {
      clearPendingMouseClick();
      return;
    }
    if ("pointerType" in click && (click as PointerEvent).pointerType !== "mouse") return;

    const hitsText = clickHitsSelectableText(click);
    if (hitsText && click.detail > 1) {
      clearPendingMouseClick();
      return;
    }
    const selection = sourceDocument.defaultView?.getSelection();
    if (selection && !selection.isCollapsed) return;
    if (!hitsText) {
      if (pendingMouseClick) turnPendingMouseClick();
      consumeReaderEvent(click, "stop");
      dispatchStep(region);
      return;
    }
    queueMouseClick(click, region);
  };

  const handleMouseDown = (event: MouseEvent) => {
    if (event.button === 2) {
      clearPendingMouseClick();
      suppressNextMouseClick(500);
    } else if (event.detail > 1 && canTurnPage() && mouseTurnRegion(event)
      && !clickHitsSelectableText(event) && sourceDocument.getSelection()?.isCollapsed) {
      // A double press in a margin can otherwise select the nearest word.
      event.preventDefault();
    }
  };
  const handleSecondaryContextMenu = () => {
    clearPendingMouseClick();
    suppressNextMouseClick(500);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!canTurnPage() || !eventBelongsToReader(event) || !event.isPrimary
      || event.button !== 0 || event.ctrlKey) return;
    if (event.pointerType === "mouse") {
      handleMousePointerDown(event);
      return;
    }
    if (resolveReaderPointerIntent(event.target) !== "content") return;
    if (session) return;
    claimReaderPointer(event, "content");
    const current: PointerSession = {
      claimEvent: event,
      motion: new PointerMotion(event.clientX, event.clientY, event.timeStamp, {
        axisRatio: TOUCH_AXIS_RATIO,
        threshold: TOUCH_PAN_THRESHOLD_PX,
      }),
      selecting: false,
    };
    session = current;
    inertia.stop();
    if (event.pointerType === "touch") {
      current.longPressTimer = window.setTimeout(() => {
        if (session === current && !current.motion.moved) current.selecting = true;
      }, TOUCH_LONG_PRESS_DELAY_MS);
    }
  };
  const handlePointerMove = (event: PointerEvent) => {
    const current = session;
    if (!current || event.pointerId !== current.claimEvent.pointerId) return;
    const movement = current.motion.move(event.clientX, event.clientY, event.timeStamp);
    if (current.motion.moved) clearLongPress(current);
    if (current.selecting || !canTurnPage()) return;
    const renderer = getView()?.renderer;
    if (!renderer || renderer.mode === "fixed") return;
    const axis = renderer.scrollProp === "scrollLeft" ? "horizontal" : "vertical";
    if (movement.axis !== axis) return;
    consumeReaderEvent(event, "stop");
    current.panned = renderer;
    renderer.panBy(-movement.deltaX, -movement.deltaY);
  };
  const handlePointerEnd = (event: PointerEvent) => {
    const current = session;
    if (!current || event.pointerId !== current.claimEvent.pointerId) return;
    const owner = endPointerSession(current);
    if (owner !== "content") return;
    if (current.selecting || !canTurnPage()) return;

    const renderer = getView()?.renderer;
    if (event.type === "pointercancel") {
      current.panned?.settle?.(0, 0);
      return;
    }
    if (current.motion.isTap(event.clientX, event.clientY)) {
      const selection = sourceDocument.defaultView?.getSelection();
      if (selection && !selection.isCollapsed) return;
      const region = tapRegion(event.clientX, event.clientY);
      if (!region) return;
      if (region !== "center" && renderer?.mode === "scrolled") return;
      consumeReaderEvent(event, "stop");
      if (region === "center") dispatchCommand("toggle-dock");
      else dispatchStep(region);
      return;
    }
    if (!renderer || current.panned !== renderer) return;
    const [pointerVelocityX, pointerVelocityY] = current.motion.velocity(event.timeStamp);
    const velocityX = -pointerVelocityX;
    const velocityY = -pointerVelocityY;
    if (renderer.mode === "paginated") renderer.settle?.(velocityX, velocityY);
    else if (renderer.mode === "scrolled") {
      const velocity = renderer.scrollProp === "scrollLeft" ? velocityX : velocityY;
      inertia.start(renderer.reversed ? -velocity : velocity);
    }
  };

  // Opening an overlay invalidates input already in flight, even if it closes
  // before the delayed click or pointer release would otherwise run.
  const cancelPendingInput = () => {
    clearPendingMouseClick();
    if (mouseSelection) {
      consumeReaderPointerClaim(mouseSelection.claimEvent);
      mouseSelection = null;
    }
    if (session) endPointerSession(session);
  };
  const stopOverlaySubscription = overlayInput.subscribe(cancelPendingInput);

  const capture = { capture: true, signal: events.signal };
  target.addEventListener("click", handleMouseClick, capture);
  target.addEventListener("mousedown", handleMouseDown as EventListener, capture);
  target.addEventListener("contextmenu", handleSecondaryContextMenu, capture);
  target.addEventListener("pointerdown", handlePointerDown as EventListener, capture);
  targetWindow.addEventListener("blur", () => {
    session?.panned?.settle?.(0, 0);
    cancelPendingInput();
  }, { signal: events.signal });
  targetWindow.addEventListener("pointermove", handleMousePointerMove, capture);
  targetWindow.addEventListener("pointermove", handlePointerMove, { ...capture, passive: false });
  for (const type of ["pointerup", "pointercancel"] as const) {
    targetWindow.addEventListener(type, handleMousePointerEnd, capture);
    targetWindow.addEventListener(type, handlePointerEnd, capture);
  }
  return () => {
    stopOverlaySubscription();
    cancelPendingInput();
    clearClickSuppression();
    events.abort();
  };
}
