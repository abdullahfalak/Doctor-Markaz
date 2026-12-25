"use client";

import { type RefObject, useEffect, useId, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(", ");

export type ModalStackEntry = {
  id: string;
  getContainer: () => HTMLElement | null;
  onClose: () => void;
  isDisabled: () => boolean;
  getDocument: () => Document | null;
};

export type ModalStackManager = {
  register: (entry: ModalStackEntry) => void;
  unregister: (id: string) => void;
  getTopId: () => string | null;
  getOpenCount: () => number;
  hasActiveKeyListener: () => boolean;
};

function isElementVisibleForFocus(el: HTMLElement): boolean {
  if (el.hasAttribute?.("hidden")) return false;
  if (typeof el.closest === "function" && el.closest("[hidden]")) return false;

  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
    } catch {
      // Ignore non-DOM element errors in synthetic environments
    }
  }

  return true;
}

export function isElementFocusable(el: unknown): el is HTMLElement {
  if (!el || typeof el !== "object") return false;
  const candidate = el as HTMLElement & { disabled?: boolean };
  if (typeof candidate.focus !== "function") return false;
  if (candidate.disabled === true) return false;
  if (typeof candidate.hasAttribute === "function" && candidate.hasAttribute("disabled")) {
    return false;
  }
  return isElementVisibleForFocus(candidate);
}

export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container || typeof container.querySelectorAll !== "function") return [];
  const matches = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return matches.filter((el) => isElementFocusable(el));
}

function isTargetInsideContainer(
  container: HTMLElement,
  target: Element | null,
  focusables: HTMLElement[]
): boolean {
  if (!target) return false;
  if (target === container) return true;
  if (typeof container.contains === "function") {
    try {
      return container.contains(target);
    } catch {
      // Fall back to list membership check for lightweight mocks
    }
  }
  return focusables.includes(target as HTMLElement);
}

export function createModalStackManager(): ModalStackManager {
  let stack: ModalStackEntry[] = [];
  let savedBodyOverflow: string | null = null;
  let attachedDoc: Document | null = null;
  let keydownHandler: ((event: KeyboardEvent) => void) | null = null;

  const detachKeyListener = () => {
    if (attachedDoc && keydownHandler && typeof attachedDoc.removeEventListener === "function") {
      attachedDoc.removeEventListener("keydown", keydownHandler);
    }
    attachedDoc = null;
    keydownHandler = null;
  };

  const restoreBodyScroll = (doc: Document | null) => {
    const body = doc?.body;
    if (body && body.style && savedBodyOverflow !== null) {
      body.style.overflow = savedBodyOverflow;
    } else if (body && body.style && savedBodyOverflow === null) {
      body.style.overflow = "";
    }
    savedBodyOverflow = null;
  };

  const handleGlobalKeyDown = (event: KeyboardEvent) => {
    const top = stack[stack.length - 1];
    if (!top) return;

    if (event.key === "Escape") {
      if (top.isDisabled()) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      top.onClose();
      return;
    }

    if (event.key !== "Tab") return;

    const container = top.getContainer();
    const doc = top.getDocument() ?? attachedDoc;
    if (!container || !doc) return;

    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof container.focus === "function") {
        container.focus();
      }
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = doc.activeElement ?? null;
    const inside = isTargetInsideContainer(container, active, focusables);

    if (!inside || active === container) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }

    if (event.shiftKey && active === first) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      last.focus();
      return;
    }

    if (!event.shiftKey && active === last) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      first.focus();
    }
  };

  const register = (entry: ModalStackEntry) => {
    const wasEmpty = stack.length === 0;
    stack = stack.filter((item) => item.id !== entry.id);

    if (wasEmpty) {
      const doc = entry.getDocument();
      if (doc?.body?.style) {
        savedBodyOverflow = doc.body.style.overflow ?? "";
        doc.body.style.overflow = "hidden";
      }
      if (doc && typeof doc.addEventListener === "function") {
        keydownHandler = handleGlobalKeyDown;
        attachedDoc = doc;
        doc.addEventListener("keydown", keydownHandler);
      }
    }

    stack.push(entry);
  };

  const unregister = (id: string) => {
    const existed = stack.some((item) => item.id === id);
    if (!existed) return;

    const lastKnownDoc =
      stack.find((item) => item.id === id)?.getDocument() ?? attachedDoc;
    stack = stack.filter((item) => item.id !== id);

    if (stack.length === 0) {
      restoreBodyScroll(lastKnownDoc);
      detachKeyListener();
    }
  };

  return {
    register,
    unregister,
    getTopId: () => (stack.length > 0 ? stack[stack.length - 1].id : null),
    getOpenCount: () => stack.length,
    hasActiveKeyListener: () => attachedDoc !== null && keydownHandler !== null,
  };
}

export const sharedModalStackManager = createModalStackManager();

export type UseModalAccessibilityOptions<T extends HTMLElement = HTMLDivElement> = {
  isOpen: boolean;
  onClose: () => void;
  disabled?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  dialogRef?: RefObject<T | null>;
  manager?: ModalStackManager;
};

export function useModalAccessibility<T extends HTMLElement = HTMLDivElement>({
  isOpen,
  onClose,
  disabled = false,
  initialFocusRef,
  dialogRef: externalDialogRef,
  manager = sharedModalStackManager,
}: UseModalAccessibilityOptions<T>) {
  const internalDialogRef = useRef<T | null>(null);
  const dialogRef = externalDialogRef ?? internalDialogRef;
  const rawId = useId();
  const safeId = rawId.replace(/:/g, "");
  const titleId = `modal-title-${safeId}`;
  const descriptionId = `modal-desc-${safeId}`;

  const onCloseRef = useRef(onClose);
  const disabledRef = useRef(disabled);
  const initialFocusRefRef = useRef(initialFocusRef);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  useEffect(() => {
    initialFocusRefRef.current = initialFocusRef;
  }, [initialFocusRef]);

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;

    const doc = document;
    const previousActiveElement = isElementFocusable(doc.activeElement)
      ? doc.activeElement
      : null;

    manager.register({
      id: safeId,
      getContainer: () => dialogRef.current,
      onClose: () => onCloseRef.current(),
      isDisabled: () => Boolean(disabledRef.current),
      getDocument: () => (typeof document !== "undefined" ? document : doc),
    });

    const container = dialogRef.current;
    if (container) {
      const preferredTarget = initialFocusRefRef.current?.current ?? null;
      if (isElementFocusable(preferredTarget)) {
        preferredTarget.focus();
      } else {
        const focusables = getFocusableElements(container);
        if (focusables.length > 0) {
          focusables[0].focus();
        } else if (typeof container.focus === "function") {
          container.focus();
        }
      }
    }

    return () => {
      manager.unregister(safeId);

      if (
        previousActiveElement &&
        previousActiveElement.isConnected !== false &&
        isElementFocusable(previousActiveElement)
      ) {
        previousActiveElement.focus();
      }
    };
  }, [isOpen, safeId, manager, dialogRef]);

  return {
    dialogRef,
    titleId,
    descriptionId,
  };
}
