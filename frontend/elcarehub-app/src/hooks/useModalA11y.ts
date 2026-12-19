"use client";

import { useEffect, useRef, useId } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focusable elements that are actually reachable — excludes disabled and hidden/off-screen ones. */
function getFocusable(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      el.offsetParent !== null &&
      el.getAttribute("aria-hidden") !== "true" &&
      !el.closest('[aria-hidden="true"]') &&
      !el.closest("[hidden]")
  );
}

export function useModalA11y(isOpen: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Stable, unique ids so modals can wire aria-labelledby / aria-describedby
  // to their heading and description elements.
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!isOpen) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    // Capture the page scroll position so it can be restored when the modal
    // closes. On mobile, focusing the dialog or its fields (and the virtual
    // keyboard resizing the viewport) can otherwise leave the page scrolled
    // somewhere unexpected.
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const dialog = dialogRef.current;
    // Focus the dialog surface itself (not an arbitrary first field, which can
    // be surprising or trigger a mobile keyboard) so assistive tech announces
    // the dialog's label immediately on open. The dialog must be focusable
    // (tabIndex={-1}) and labelled via aria-labelledby={titleId} so the
    // heading is announced as the dialog's accessible name.
    dialog?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab" || !dialog) return;

      const focusable = getFocusable(dialog);

      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement as HTMLElement;

      // If focus somehow landed outside the trap (or on a control that just
      // became disabled/hidden), pull it back in rather than letting Tab
      // escape the dialog.
      if (!dialog.contains(active) || !focusable.includes(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      // Restore focus without letting the browser scroll the page, then put
      // the scroll position back where it was before the modal opened.
      if (previousFocus?.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
      window.scrollTo(scrollX, scrollY);
    };
  }, [isOpen]);

  return { dialogRef, titleId, descriptionId, headingProps: { id: titleId } };
}
