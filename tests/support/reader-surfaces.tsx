import { createRoot } from "react-dom/client";
import { applyReaderTheme } from "../../app/reader/settings";
import { overlayInput } from "../../app/reader/overlay-input";
import { AnnotationPopover } from "../../app/reader/ui/components/annotation-popover";
import { ContentContextMenu } from "../../app/reader/ui/components/context-menu";
import { TocPage } from "../../app/reader/ui/components/toc-page";
import type { TocItem } from "../../app/renderer";

const host = document.createElement("div");
host.className = "reader-app";
document.body.replaceChildren(host);
const root = createRoot(host);
window.addEventListener("keydown", overlayInput.capture, true);
const close = () => root.render(null);
export { applyReaderTheme };

export function showMenu(x: number, y: number) {
  root.render(<ContentContextMenu onClose={close} state={{
    menu: {
      canAnnotate: true, canCopy: true, canDelete: true, canHighlight: true,
      canTranslate: true, translationExternal: true, canAskLlm: true, x, y,
    },
    onAction: (action) => { host.dataset.action = action; },
    onClose: close,
  }} />);
}

export function showAnnotation(x: number, y: number) {
  root.render(<AnnotationPopover detail={{ note: "Editable note", sourceText: "Selected text", value: "fixture", x, y }}
    onClose={close} onChange={() => {}} onDelete={() => {}} />);
}

export function showContents() {
  let item: TocItem = { label: "A deeply nested entry with a long title that wraps in narrow windows", href: "chapter.xhtml" };
  for (let depth = 10; depth > 0; depth--) item = { label: `Section ${depth}`, subitems: [item] };
  root.render(<TocPage open onClose={close} onNavigate={() => {}} state={{ items: [item], currentHref: "chapter.xhtml" }} />);
}
