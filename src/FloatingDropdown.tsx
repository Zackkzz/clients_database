import { useLayoutEffect, useRef, type HTMLAttributes } from "react";

const viewportInset = 8;
const inputGap = 6;
const maxMenuHeight = 300;

function viewportBounds() {
  const viewport = window.visualViewport;
  return {
    left: viewport?.offsetLeft ?? 0,
    top: viewport?.offsetTop ?? 0,
    width: viewport?.width ?? window.innerWidth,
    height: viewport?.height ?? window.innerHeight,
  };
}

/** Keep keyboard navigation inside the dropdown's scroll area. */
export function revealDropdownOption(id: string) {
  const option = document.getElementById(id);
  const menu = option?.closest<HTMLElement>("[popover]");
  if (!option || !menu) return;
  const optionRect = option.getBoundingClientRect();
  const contentTop = menu.getBoundingClientRect().top + menu.clientTop;
  const { paddingTop, paddingBottom } = getComputedStyle(menu);
  const top = contentTop + parseFloat(paddingTop);
  const bottom = contentTop + menu.clientHeight - parseFloat(paddingBottom);
  if (optionRect.top < top || optionRect.height > bottom - top) {
    menu.scrollTop += Math.floor(optionRect.top - top);
  } else if (optionRect.bottom > bottom) {
    menu.scrollTop += Math.ceil(optionRect.bottom - bottom);
  }
}

function availableBelow(
  rect: DOMRect,
  viewport: ReturnType<typeof viewportBounds>,
) {
  return Math.max(
    0,
    viewport.top + viewport.height - rect.bottom - inputGap - viewportInset,
  );
}

/** Render directly after the input control. The top layer escapes table and dialog clipping. */
export function FloatingDropdown({
  children,
  style,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current;
    const anchor = menu?.previousElementSibling;
    if (!menu || !(anchor instanceof HTMLElement)) return;
    // Keep the DOM relationship intact for blur handling and modal focus containment.
    menu.showPopover?.();
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const viewport = viewportBounds();
      const width = Math.min(
        rect.width,
        Math.max(0, viewport.width - 2 * viewportInset),
      );
      const left = Math.max(
        viewport.left + viewportInset,
        Math.min(rect.left, viewport.left + viewport.width - width - viewportInset),
      );
      menu.style.width = `${width}px`;
      menu.style.maxHeight = `${Math.min(maxMenuHeight, availableBelow(rect, viewport))}px`;
      menu.style.left = `${left}px`;
      menu.style.top = `${rect.bottom + inputGap}px`;
    };
    position();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(position);
    observer?.observe(anchor);
    observer?.observe(menu);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
      if (menu.matches(":popover-open")) menu.hidePopover?.();
    };
  }, []);
  return (
    <div
      {...props}
      ref={ref}
      popover="manual"
      style={{
        ...style,
        position: "fixed",
        margin: 0,
        right: "auto",
        bottom: "auto",
        boxSizing: "border-box",
        overscrollBehaviorY: "contain",
      }}
    >
      {children}
    </div>
  );
}
