import { overlayInput, overlayInputEvents } from "./overlay-input";
import { WheelGestures } from "wheel-gestures";
import { WheelInputSession } from "./wheel-input-session";
import type { ReadingDirection, StepDirection } from "./model";
import type { ReaderView } from "../renderer";
import type { Navigation } from "./navigation";
import { KineticScroller } from "./kinetic-scroller";
import { bindPointerInput } from "./pointer-input";
import type { ReaderCommand } from "./ui/model";
import {
  consumeReaderEvent,
  resolveReaderPointerIntent,
} from "./interaction-arbiter";
import { installMousePageGesture } from "./mouse-page-gesture";

const SCROLL_KEY_DISTANCE_RATIO = 0.48;
const SECTION_EDGE_EPSILON = 2;
const COARSE_WHEEL_DELTA_PX = 32;
const WHEEL_SCROLL_GAIN = 1.4;
const WHEEL_SWIPE_AXIS_RATIO = 1.35;
const WHEEL_SWIPE_MIN_DISTANCE = 42;
const WHEEL_SWIPE_MIN_VELOCITY = 0.32;
const STEP_COMMANDS = {
  left: "step-left",
  right: "step-right",
} as const satisfies Record<StepDirection, ReaderCommand>;

function isEditableTarget(target: EventTarget | null) {
  if (!target || (target as Node).nodeType !== Node.ELEMENT_NODE) return false;
  const element = target as HTMLElement;
  return element.isContentEditable || Boolean(element.closest(
    "input, select, textarea, button, summary, audio, video, a[href], [role='slider'], [contenteditable]:not([contenteditable='false'])",
  ));
}

function getKeyboardScrollDistance() {
  return Math.max(120, Math.round(window.innerHeight * SCROLL_KEY_DISTANCE_RATIO));
}

type ViewerInputOptions = {
  getView: () => ReaderView | null;
  getNavigation: () => Navigation | null;
  getFlow: () => "paginated" | "scrolled";
  canTurnPage: () => boolean;
  onChapterBoundary: (direction: ReadingDirection, pending: boolean) => void;
  onScrollEdge: (direction: ReadingDirection) => void;
  dispatchCommand: (command: ReaderCommand) => void;
  dispatchProgressReturn: () => void;
  dispatchProgressSeek: (progress: number) => void;
  dispatchSettings: () => void;
};

/** Normalizes keyboard, wheel, and pointer input from both the shell and reader iframes. */
export function createViewerInput(options: ViewerInputOptions) {
  const canTurnPage = () => !overlayInput.locked && options.canTurnPage();
  const inputTargets = new Map<Document, () => void>();
  const bindings = new Map<ReaderView, {
    previousTouchAction: string;
    contentEvents: AbortController;
    stopShellDrag: () => void;
  }>();
  let wheelBoundaryConsumed = false;
  let wheelBoundaryDirection: ReadingDirection | null = null;
  let progressPrefix = "";
  let wheelActive = false;
  let bindingRevision = 0;
  const dispatchStep = (direction: StepDirection) => options.dispatchCommand(STEP_COMMANDS[direction]);

  const clearWheelBoundary = () => {
    if (wheelBoundaryDirection !== null) options.onChapterBoundary(wheelBoundaryDirection, false);
    wheelBoundaryDirection = null;
    if (!wheelActive) wheelBoundaryConsumed = false;
  };

  const crossWheelBoundary = (direction: ReadingDirection, distance: number) => {
    if (wheelBoundaryConsumed) return;
    wheelBoundaryConsumed = true;
    wheelBoundaryDirection = direction;
    options.onChapterBoundary(direction, true);
    const navigation = options.getNavigation();
    const revision = bindingRevision;
    const crossing = direction < 0 ? navigation?.prev(distance) : navigation?.next(distance);
    void Promise.resolve(crossing)
      .catch((error) => console.warn("Failed to cross reader chapter boundary.", error))
      .finally(() => { if (revision === bindingRevision) clearWheelBoundary(); });
  };

  const getSectionScrollMetrics = () => {
    const renderer = options.getView()?.renderer;
    if (!renderer || renderer.mode === "fixed") return null;
    const { end, start, viewSize } = renderer;
    return { end, renderer, start, viewSize };
  };

  const eventBelongsToReader = (event: { target?: EventTarget | null }) => {
    const target = event.target as Node | null;
    // DOM nodes from a reader iframe do not pass the host realm's instanceof Node.
    if (!target || typeof target !== "object" || typeof target.nodeType !== "number") return false;
    if (target.ownerDocument !== document) return true;
    const view = options.getView();
    return Boolean(view && (target === view || view.contains(target)));
  };

  const signalScrollEdge = (direction: ReadingDirection) => {
    if (options.getFlow() === "scrolled") options.onScrollEdge(direction);
  };

  const scrollWheelBy = (delta: number) => {
    if (!canTurnPage() || options.getFlow() !== "scrolled") return false;
    const metrics = getSectionScrollMetrics();
    if (!metrics) return false;
    if (!delta) return false;
    const direction: ReadingDirection = delta < 0 ? -1 : 1;
    const remaining = direction < 0 ? metrics.start : metrics.viewSize - metrics.end;
    if (remaining <= SECTION_EDGE_EPSILON) {
      const atBookEdge = direction < 0 ? metrics.renderer.atStart : metrics.renderer.atEnd;
      if (atBookEdge) signalScrollEdge(direction);
      else crossWheelBoundary(direction, Math.abs(delta));
      return false;
    }
    const applied = Math.sign(delta) * Math.min(Math.abs(delta), remaining);
    options.getNavigation()?.scrollBy(applied);
    return true;
  };
  const inertia = new KineticScroller({
    canRun: () => canTurnPage() && options.getFlow() === "scrolled",
    scrollBy: scrollWheelBy,
  });
  const stopOverlayInput = overlayInput.subscribe(() => {
    inertia.stop();
    progressPrefix = "";
  });

  const scrollCurrentSectionWithBounds = (direction: ReadingDirection, distance: number) => {
    const metrics = getSectionScrollMetrics();
    if (!metrics) return;

    const remaining = direction < 0 ? metrics.start : metrics.viewSize - metrics.end;
    if (remaining <= SECTION_EDGE_EPSILON) {
      const atBookEdge = direction < 0 ? metrics.renderer.atStart : metrics.renderer.atEnd;
      if (atBookEdge) signalScrollEdge(direction);
      else void (direction < 0 ? options.getNavigation()?.prev(distance) : options.getNavigation()?.next(distance));
      return;
    }

    const navigation = options.getNavigation();
    void (direction < 0
      ? navigation?.prev(Math.min(distance, remaining))
      : navigation?.next(Math.min(distance, remaining)));
  };

  const turnInReadingOrder = (direction: ReadingDirection, wholePage = false) => {
    if (!canTurnPage()) return;
    const renderer = options.getView()?.renderer;
    if (!renderer) return;
    if (direction < 0 ? renderer.atStart : renderer.atEnd) {
      signalScrollEdge(direction);
      return;
    }

    const navigation = options.getNavigation();
    const movement = direction < 0
      ? wholePage ? navigation?.prevPage() : navigation?.prev()
      : wholePage ? navigation?.nextPage() : navigation?.next();
    void movement?.catch((error) => console.warn("Failed to move reader viewport.", error));
  };

  const executeStep = (direction: StepDirection) => {
    const isRtl = options.getView()?.book?.dir === "rtl";
    const forward = direction === "left" ? isRtl : !isRtl;
    turnInReadingOrder(forward ? 1 : -1);
  };

  const executePaginate = (direction: ReadingDirection) => turnInReadingOrder(direction, true);

  const scrollByKey = (direction: ReadingDirection) => {
    if (!canTurnPage()) return;
    scrollCurrentSectionWithBounds(direction, getKeyboardScrollDistance());
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    inertia.stop();
    if (event.isComposing) {
      progressPrefix = "";
      return;
    }
    if (event.ctrlKey && !event.altKey && !event.metaKey && event.key === ",") {
      progressPrefix = "";
      consumeReaderEvent(event);
      if (!event.repeat) options.dispatchSettings();
      return;
    }
    if (overlayInput.locked) {
      progressPrefix = "";
      return;
    }
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "o") {
      progressPrefix = "";
      consumeReaderEvent(event);
      if (event.repeat) return;
      options.dispatchCommand("open-toc");
      return;
    }

    if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "o") {
      progressPrefix = "";
      consumeReaderEvent(event);
      if (event.repeat) return;
      options.dispatchProgressReturn();
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      progressPrefix = "";
      consumeReaderEvent(event);
      if (event.repeat) return;
      options.dispatchCommand("save-book");
      return;
    }

    if (event.key === "Escape") {
      progressPrefix = "";
      consumeReaderEvent(event);
      options.dispatchCommand("escape");
      return;
    }

    if (isEditableTarget(event.target)) {
      progressPrefix = "";
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) {
      progressPrefix = "";
      return;
    }

    // Keep the prefix while Shift is pressed to produce the confirming uppercase G.
    if (event.key === "Shift") return;

    if (/^\d$/.test(event.key)) {
      consumeReaderEvent(event);
      if (!event.repeat) progressPrefix += event.key;
      return;
    }

    if (event.key === "G" && progressPrefix) {
      const percentage = Number(progressPrefix);
      progressPrefix = "";
      consumeReaderEvent(event);
      if (percentage <= 100) options.dispatchProgressSeek(percentage / 100);
      return;
    }

    progressPrefix = "";

    let command: ReaderCommand | undefined;
    switch (event.key) {
      case "ArrowLeft":
      case "h":
        command = "step-left";
        break;
      case "ArrowRight":
      case "l":
        command = "step-right";
        break;
      case "ArrowUp":
      case "k":
        command = options.getFlow() === "scrolled" ? "scroll-previous" : "paginate-previous";
        break;
      case "ArrowDown":
      case "j":
        command = options.getFlow() === "scrolled" ? "scroll-next" : "paginate-next";
        break;
      case " ":
        if (options.getFlow() === "scrolled") command = "scroll-next";
        break;
      case "/":
        command = "open-search";
        break;
      case "t":
        command = "open-toc";
        break;
    }
    if (!command) return;
    consumeReaderEvent(event);
    if (event.repeat && (command === "open-search" || command === "open-toc")) return;
    options.dispatchCommand(command);
  };

  const pointerOptions = {
    canTurnPage, dispatchStep, eventBelongsToReader, inertia,
    getView: options.getView, dispatchCommand: options.dispatchCommand,
  };

  const createWheelGesture = () => {
    const wheel = WheelGestures({ preventWheelAction: false });
    let swipeConsumed = false;
    const session = new WheelInputSession();
    const stopOverlaySubscription = overlayInput.subscribe(() => {
      session.cancel();
      swipeConsumed = true;
    });
    const stopListening = wheel.on("wheel", (state) => {
      if (state.isStart) {
        session.start();
        inertia.stop();
        wheelActive = true;
        swipeConsumed = false;
        if (wheelBoundaryDirection === null) wheelBoundaryConsumed = false;
      }
      if (state.isEnding || state.isMomentumCancel) {
        session.end();
        wheelActive = false;
        swipeConsumed = false;
        if (wheelBoundaryDirection === null) {
          wheelBoundaryConsumed = false;
        }
        if (state.isMomentumCancel) inertia.stop();
        return;
      }

      const event = state.event as WheelEvent;
      if (!eventBelongsToReader(event) || event.ctrlKey || event.metaKey) return;
      if (!canTurnPage() || session.cancelled) {
        session.cancel();
        consumeReaderEvent(event);
        swipeConsumed = true;
        inertia.stop();
        return;
      }
      const [axisX, axisY] = state.axisDelta;
      const deltaX = -axisX;
      const deltaY = -axisY;
      const isHorizontal = Math.abs(deltaX) >= Math.abs(deltaY) * WHEEL_SWIPE_AXIS_RATIO;
      if (isHorizontal) consumeReaderEvent(event);

      if (!state.isMomentum && !swipeConsumed && event.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        const [movementX, movementY] = state.axisMovement;
        const [velocityX] = state.axisVelocity;
        const isHorizontalSwipe = Math.abs(movementX) >= WHEEL_SWIPE_MIN_DISTANCE
          && Math.abs(movementX) >= Math.abs(movementY) * WHEEL_SWIPE_AXIS_RATIO
          && Math.abs(velocityX) >= WHEEL_SWIPE_MIN_VELOCITY;
        if (isHorizontalSwipe) {
          swipeConsumed = true;
          // wheel-gestures reverses the native X/Y signs by default. Restore
          // the browser's effective wheel direction here, just as deltaX and
          // deltaY above do, so OS natural-scrolling preferences are honored.
          const nativeMovementX = -movementX;
          session.queueTurn(() => {
            if (canTurnPage()) dispatchStep(nativeMovementX < 0 ? "left" : "right");
          });
          return;
        }
      }

      if (swipeConsumed || options.getFlow() !== "scrolled" || isHorizontal) return;
      const rawDelta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
      const delta = rawDelta * WHEEL_SCROLL_GAIN;
      const direction = Math.sign(delta);
      if (!direction) return;
      consumeReaderEvent(event);
      if (state.isMomentum) inertia.stop();
      const coarse = event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL
        || Math.abs(delta) >= COARSE_WHEEL_DELTA_PX;
      if (!state.isMomentum && coarse) inertia.pushDistance(delta);
      else scrollWheelBy(delta);
    });
    return {
      // Feed at window capture before overlay exclusion. Even blocked wheel
      // events must reach the recognizer so its stream and momentum can end.
      feed: (event: Event) => {
        const wheelEvent = event as WheelEvent;
        // Trackpad pinch is exposed as a modifier-wheel gesture by desktop
        // browsers. Never let it scale the reader chrome.
        if (wheelEvent.ctrlKey || wheelEvent.metaKey) wheelEvent.preventDefault();
        wheel.feedWheel(wheelEvent);
      },
      cancel: () => session.cancel(),
      destroy: () => {
        stopOverlaySubscription();
        session.cancel();
        stopListening();
        wheel.disconnect();
      },
    };
  };

  const wheelGesture = createWheelGesture();

  const bindSideButtonNavigation = (targetDocument: Document) => {
    const events = new AbortController();
    let pressedButton: 3 | 4 | null = null;
    let tracking: AbortController | null = null;

    function stopSideButtonEvent(event: MouseEvent | PointerEvent) {
      if (event.button !== 3 && event.button !== 4) return;
      consumeReaderEvent(event, "immediate");
    }
    function handlePointerMove(event: PointerEvent) {
      if (event.buttons & 24) consumeReaderEvent(event, "immediate");
      else stopTracking();
    }
    function startTracking() {
      if (tracking) return;
      tracking = new AbortController();
      targetDocument.addEventListener("pointermove", handlePointerMove, {
        capture: true,
        signal: AbortSignal.any([events.signal, tracking.signal]),
      });
    }
    function stopTracking() {
      pressedButton = null;
      tracking?.abort();
      tracking = null;
    }
    function handleMouseDown(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return;
      stopSideButtonEvent(event);
      if (!canTurnPage()) return;
      pressedButton = event.button;
      startTracking();
    }
    function handleMouseUp(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return;
      stopSideButtonEvent(event);
      const shouldNavigate = pressedButton === event.button;
      stopTracking();
      if (shouldNavigate && canTurnPage()) {
        options.dispatchCommand(event.button === 3 ? "paginate-previous" : "paginate-next");
      }
    }
    const targetWindow = targetDocument.defaultView;
    const stopOverlaySubscription = overlayInput.subscribe(stopTracking);

    const signal = events.signal;
    targetDocument.addEventListener("mousedown", handleMouseDown, { capture: true, signal });
    targetDocument.addEventListener("mouseup", handleMouseUp, { capture: true, signal });
    targetDocument.addEventListener("auxclick", stopSideButtonEvent, { capture: true, signal });
    targetWindow?.addEventListener("blur", stopTracking, { signal });
    return () => {
      stopOverlaySubscription();
      stopTracking();
      events.abort();
    };
  };

  const bindInputTarget = (targetDocument: Document) => {
    if (inputTargets.has(targetDocument)) return;
    const events = new AbortController();
    // Install before overlay capture so claimed drags do not become menu locks.
    const pageGesture = installMousePageGesture(
      (target) => !overlayInput.hasOverlay && options.canTurnPage()
        && (targetDocument.defaultView?.getSelection()?.isCollapsed ?? true)
        && eventBelongsToReader({ target }) && resolveReaderPointerIntent(target) === "content",
      (delta, axis) => {
        const direction = axis === "horizontal" && options.getView()?.book?.dir === "rtl"
          ? (delta === 1 ? -1 : 1) : delta;
        options.dispatchCommand(direction < 0 ? "paginate-previous" : "paginate-next");
      },
      {
        targetWindow: targetDocument.defaultView ?? window,
        cursorTarget: targetDocument.documentElement,
        onStart: () => overlayInput.beginPageGesture(),
      },
    );
    const stopPageGestureSubscription = overlayInput.subscribe(pageGesture.cancel);
    (targetDocument.defaultView ?? targetDocument).addEventListener("wheel", wheelGesture.feed, {
      capture: true,
      passive: false,
      signal: events.signal,
    });
    for (const type of overlayInputEvents) {
      (targetDocument.defaultView ?? targetDocument).addEventListener(type, overlayInput.capture, {
        capture: true,
        passive: false,
        signal: events.signal,
      });
    }
    const preventBrowserZoom = (event: Event) => event.preventDefault();
    for (const type of ["gesturestart", "gesturechange"] as const) {
      (targetDocument.defaultView ?? targetDocument).addEventListener(type, preventBrowserZoom, {
        capture: true,
        passive: false,
        signal: events.signal,
      });
    }
    const cursorStyle = targetDocument.createElement("style");
    cursorStyle.textContent = `html[data-reader-page-grabbing='true'],
      html[data-reader-page-grabbing='true'] * { cursor: grabbing !important; }`;
    targetDocument.head?.append(cursorStyle);
    const touchStyle = targetDocument === document ? null : targetDocument.createElement("style");
    if (touchStyle) {
      touchStyle.textContent = "html { touch-action: none !important; }";
      targetDocument.head?.append(touchStyle);
    }
    targetDocument.addEventListener("keydown", handleKeyDown, { signal: events.signal });
    const stopPointer = targetDocument === document
      ? () => {}
      : bindPointerInput(targetDocument, targetDocument, pointerOptions);
    const stopSideButtons = bindSideButtonNavigation(targetDocument);
    inputTargets.set(targetDocument, () => {
      stopPageGestureSubscription();
      pageGesture.dispose();
      cursorStyle.remove();
      stopPointer();
      stopSideButtons();
      events.abort();
      touchStyle?.remove();
    });
  };

  const unbindInputTarget = (targetDocument: Document) => {
    inputTargets.get(targetDocument)?.();
    inputTargets.delete(targetDocument);
  };

  const bindReaderView = (view: ReaderView) => {
    if (bindings.has(view)) return;
    const previousTouchAction = view.style.touchAction;
    view.style.touchAction = "none";
    const stopShellDrag = bindPointerInput(view, document, pointerOptions);
    const contentEvents = new AbortController();
    view.observeContent(({ doc }, signal) => {
      bindInputTarget(doc);
      signal.addEventListener("abort", () => unbindInputTarget(doc), { once: true });
    }, contentEvents.signal);
    bindings.set(view, { previousTouchAction, contentEvents, stopShellDrag });
  };

  const unbindReaderView = (view: ReaderView) => {
    const binding = bindings.get(view);
    if (!binding) return;
    ++bindingRevision;
    wheelGesture.cancel();
    wheelActive = false;
    clearWheelBoundary();
    inertia.stop();
    progressPrefix = "";
    binding.stopShellDrag();
    binding.contentEvents.abort();
    if (binding.previousTouchAction) view.style.touchAction = binding.previousTouchAction;
    else view.style.removeProperty("touch-action");
    bindings.delete(view);
  };

  bindInputTarget(document);
  return {
    bindReaderView,
    destroy: () => {
      stopOverlayInput();
      inertia.stop();
      wheelActive = false;
      clearWheelBoundary();
      bindings.forEach((_, view) => unbindReaderView(view));
      inputTargets.forEach((dispose) => dispose());
      inputTargets.clear();
      wheelGesture.destroy();
    },
    scrollByKey,
    executeStep,
    executePaginate,
    unbindReaderView,
  };
}
