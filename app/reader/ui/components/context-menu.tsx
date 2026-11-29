import { useLayoutEffect, useRef } from "react";
import { Copy, MessageSquareMore, Highlighter, Languages, SquarePen, Trash2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { usePointPopover } from "./use-point-popover";
import type { ContentContextAction, ContentContextMenuDetail } from "../model";

const menuItems = [
  { action: "copy", enabledBy: "canCopy", icon: Copy, label: "Copy" },
  { action: "translate", enabledBy: "canTranslate", icon: Languages, label: "Translate" },
  { action: "llm", enabledBy: "canAskLlm", icon: MessageSquareMore, label: "Ask LLM" },
  { action: "highlight", enabledBy: "canHighlight", icon: Highlighter, label: "Highlight" },
  { action: "annotate", enabledBy: "canAnnotate", icon: SquarePen, label: "Annotate" },
  { action: "delete", destructive: true, enabledBy: "canDelete", icon: Trash2, label: "Delete" },
] as const;

export function ContentContextMenu({ onClose, state }: {
  onClose: () => void;
  state: ContentContextMenuDetail | null;
}) {
  const menu = state?.menu;
  const root = useRef<HTMLDivElement>(null);
  const popover = usePointPopover({
    gap: 4,
    onDismiss: onClose,
    open: Boolean(menu),
    x: menu?.x ?? 0,
    y: menu?.y ?? 0,
  });

  useLayoutEffect(() => {
    if (menu) root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menu]);

  if (!menu) return null;
  const visibleItems = menuItems.filter((item) => menu[item.enabledBy]);

  return (
    <div
      className="reader-context-menu"
      popover="manual"
      ref={(element) => {
        root.current = element;
        popover.setPopover(element);
      }}
      aria-label="Reading actions"
      role="menu"
      onKeyDown={(event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        const index = items.findIndex((item) => item === document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[next]?.focus();
      }}
      style={popover.popoverStyle}
    >
      {visibleItems.map((item) => (
        <ContextMenuItem
          {...item}
          label={item.action === "translate" && menu.translationExternal ? "Translate (Google Translate)" : item.label}
          key={item.action}
          onSelect={(action) => {
            state.onAction(action);
            onClose();
          }}
        />
      ))}
    </div>
  );
}

function ContextMenuItem({
  action,
  destructive = false,
  icon: Icon,
  label,
  onSelect,
}: {
  action: ContentContextAction;
  destructive?: boolean;
  icon: LucideIcon;
  label: string;
  onSelect: (action: ContentContextAction) => void;
}) {
  return (
    <button
      className={`reader-context-menu-item${destructive ? " is-destructive" : ""}`}
      data-action={action}
      role="menuitem"
      type="button"
      onClick={() => onSelect(action)}
    >
      <Icon aria-hidden="true" />
      <span className="min-w-0">{label}</span>
    </button>
  );
}
