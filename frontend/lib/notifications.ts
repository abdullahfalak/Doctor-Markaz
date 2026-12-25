"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type NotificationVariant = "success" | "error" | "warning" | "info";

export type AccessibleNoticeInput = {
  variant: NotificationVariant;
  message: string;
  title?: string;
  autoDismissMs?: number | null;
  dedupeKey?: string;
};

export type AccessibleNoticeItem = {
  id: string;
  variant: NotificationVariant;
  title: string;
  message: string;
  dedupeKey: string;
  createdAt: number;
  autoDismissMs: number | null;
};

export type NotificationTimers = {
  nowFn?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
};

export type UseAccessibleNotificationsOptions = {
  defaultAutoDismissMs?: number;
  maxItems?: number;
  timers?: NotificationTimers;
};

export const DEFAULT_AUTO_DISMISS_MS = 6000;
const MAX_ACTIVE_NOTICES = 5;

const DEFAULT_TITLES: Record<NotificationVariant, string> = {
  success: "Success",
  error: "Error",
  warning: "Warning",
  info: "Information",
};

export function resolveAutoDismissMs(
  variant: NotificationVariant,
  explicitMs?: number | null,
  defaultAutoDismissMs = DEFAULT_AUTO_DISMISS_MS
): number | null {
  if (explicitMs === null) return null;
  if (typeof explicitMs === "number" && Number.isFinite(explicitMs) && explicitMs > 0) {
    return explicitMs;
  }
  // Errors and warnings remain visible until dismissed so critical details are readable.
  if (variant === "error" || variant === "warning") {
    return null;
  }
  return defaultAutoDismissMs > 0 ? defaultAutoDismissMs : null;
}

export function getNotificationLiveAttributes(variant: NotificationVariant): {
  role: "alert" | "status";
  "aria-live": "assertive" | "polite";
  "aria-atomic": true;
} {
  if (variant === "error" || variant === "warning") {
    return {
      role: "alert",
      "aria-live": "assertive",
      "aria-atomic": true,
    };
  }
  return {
    role: "status",
    "aria-live": "polite",
    "aria-atomic": true,
  };
}

export function enqueueAccessibleNotice(
  current: AccessibleNoticeItem[],
  next: AccessibleNoticeItem,
  maxItems = MAX_ACTIVE_NOTICES
): { items: AccessibleNoticeItem[]; added: boolean; replacedId: string | null } {
  const duplicateIndex = current.findIndex((item) => item.dedupeKey === next.dedupeKey);
  if (duplicateIndex !== -1) {
    const existing = current[duplicateIndex];
    const updated = current.map((item, idx) =>
      idx === duplicateIndex
        ? { ...item, createdAt: next.createdAt, title: next.title, message: next.message }
        : item
    );
    return { items: updated, added: false, replacedId: existing.id };
  }

  let nextList = [...current, next];
  if (nextList.length > maxItems) {
    // Prefer evicting oldest low-priority non-error item before touching active errors/warnings
    const evictIdx = nextList.findIndex(
      (item, idx) => idx < nextList.length - 1 && item.variant !== "error" && item.variant !== "warning"
    );
    const removeAt = evictIdx !== -1 ? evictIdx : 0;
    nextList = nextList.filter((_, idx) => idx !== removeAt);
  }

  return { items: nextList, added: true, replacedId: null };
}

export function useAccessibleNotifications(options: UseAccessibleNotificationsOptions = {}) {
  const {
    defaultAutoDismissMs = DEFAULT_AUTO_DISMISS_MS,
    maxItems = MAX_ACTIVE_NOTICES,
    timers,
  } = options;

  const [notices, setNotices] = useState<AccessibleNoticeItem[]>([]);
  const seqRef = useRef(0);
  const timeoutMapRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const timersRef = useRef(timers);

  useEffect(() => {
    timersRef.current = timers;
  }, [timers]);

  const clearTimerFor = useCallback((id: string) => {
    const existingTimer = timeoutMapRef.current.get(id);
    if (existingTimer !== undefined) {
      const clearFn = timersRef.current?.clearTimeoutFn ?? clearTimeout;
      clearFn(existingTimer);
      timeoutMapRef.current.delete(id);
    }
  }, []);

  const dismissNotice = useCallback(
    (id: string) => {
      clearTimerFor(id);
      setNotices((prev) => prev.filter((item) => item.id !== id));
    },
    [clearTimerFor]
  );

  const clearAll = useCallback(() => {
    const clearFn = timersRef.current?.clearTimeoutFn ?? clearTimeout;
    for (const timer of timeoutMapRef.current.values()) {
      clearFn(timer);
    }
    timeoutMapRef.current.clear();
    setNotices([]);
  }, []);

  useEffect(() => {
    const map = timeoutMapRef.current;
    return () => {
      const clearFn = timersRef.current?.clearTimeoutFn ?? clearTimeout;
      for (const timer of map.values()) {
        clearFn(timer);
      }
      map.clear();
    };
  }, []);

  const notify = useCallback(
    (input: AccessibleNoticeInput): string | null => {
      const cleanMessage = input.message.trim();
      if (!cleanMessage) return null;

      const variant = input.variant;
      const title = (input.title || DEFAULT_TITLES[variant]).trim();
      const autoDismissMs = resolveAutoDismissMs(
        variant,
        input.autoDismissMs,
        defaultAutoDismissMs
      );
      const dedupeKey = input.dedupeKey || `${variant}::${title}::${cleanMessage}`;
      const id = `dm-notice-${++seqRef.current}`;
      const nowFn = timersRef.current?.nowFn ?? (() => Date.now());
      const setTimeoutFn =
        timersRef.current?.setTimeoutFn ??
        ((fn: () => void, ms: number) => setTimeout(fn, ms));

      const item: AccessibleNoticeItem = {
        id,
        variant,
        title,
        message: cleanMessage,
        dedupeKey,
        createdAt: nowFn(),
        autoDismissMs,
      };

      let targetId = id;
      let shouldSchedule = true;

      setNotices((prev) => {
        const result = enqueueAccessibleNotice(prev, item, maxItems);
        if (!result.added && result.replacedId) {
          targetId = result.replacedId;
          shouldSchedule = false;
        }
        return result.items;
      });

      if (shouldSchedule && autoDismissMs !== null) {
        const timer = setTimeoutFn(() => {
          timeoutMapRef.current.delete(targetId);
          setNotices((prev) => prev.filter((notice) => notice.id !== targetId));
        }, autoDismissMs);
        timeoutMapRef.current.set(targetId, timer);
      }

      return targetId;
    },
    [defaultAutoDismissMs, maxItems]
  );

  const notifySuccess = useCallback(
    (message: string, title?: string) => notify({ variant: "success", message, title }),
    [notify]
  );

  const notifyError = useCallback(
    (message: string, title?: string) => notify({ variant: "error", message, title }),
    [notify]
  );

  const notifyWarning = useCallback(
    (message: string, title?: string) => notify({ variant: "warning", message, title }),
    [notify]
  );

  const notifyInfo = useCallback(
    (message: string, title?: string) => notify({ variant: "info", message, title }),
    [notify]
  );

  return {
    notices,
    notify,
    notifySuccess,
    notifyError,
    notifyWarning,
    notifyInfo,
    dismissNotice,
    clearAll,
  };
}
