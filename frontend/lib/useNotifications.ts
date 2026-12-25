"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import { createAdaptivePoller, type AdaptivePoller, type PollTickOutcome } from "@/lib/polling";
import type { NotificationItem } from "@/components/NotificationBell";

const PAGE_SIZE = 25;

type NotificationFetchResult =
  | {
      ok: true;
      notifications: NotificationItem[];
      unreadCount: number;
      totalCount: number;
      hasMore: boolean;
    }
  | {
      ok: false;
      status: number;
      retryAfterHeader: string | null;
      error: string;
    };

export function useNotifications(
  enabled: boolean,
  options?: { onUnauthorized?: (reason?: string) => void }
) {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const hasLoadedRef = useRef(false);
  const notificationsCountRef = useRef(0);
  const pollerRef = useRef<AdaptivePoller | null>(null);
  const unauthorizedHandledRef = useRef(false);
  const onUnauthorizedRef = useRef(options?.onUnauthorized);

  useEffect(() => {
    onUnauthorizedRef.current = options?.onUnauthorized;
  }, [options?.onUnauthorized]);

  const handleUnauthorizedOnce = useCallback((reason?: string) => {
    if (unauthorizedHandledRef.current) return;
    unauthorizedHandledRef.current = true;
    pollerRef.current?.stop();
    if (onUnauthorizedRef.current) {
      onUnauthorizedRef.current(reason);
    } else if (typeof window !== "undefined") {
      localStorage.removeItem("doctorMarkazToken");
      localStorage.removeItem("doctorMarkazUser");
    }
  }, []);

  const runNotificationRequest = useCallback(
    async ({
      limit,
      offset,
      signal,
    }: {
      limit: number;
      offset: number;
      signal?: AbortSignal;
    }): Promise<NotificationFetchResult | null> => {
      const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      if (!token || !enabled) return null;

      const res = await fetch(`${API_URL}/api/notifications?limit=${limit}&offset=${offset}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });

      if (!res.ok) {
        const retryAfterHeader = res.headers.get("Retry-After");
        if (res.status === 401 || res.status === 403) {
          return { ok: false, status: res.status, retryAfterHeader, error: "" };
        }
        if (res.status === 429) {
          return {
            ok: false,
            status: 429,
            retryAfterHeader,
            error: "Notifications refresh paused briefly due to high request rate.",
          };
        }
        const data = await res.json().catch(() => ({}));
        return {
          ok: false,
          status: res.status,
          retryAfterHeader,
          error: data.message || "Failed to load notifications.",
        };
      }

      const data = await res.json();
      if (!data.success) {
        return {
          ok: false,
          status: res.status,
          retryAfterHeader: null,
          error: data.message || "Failed to load notifications.",
        };
      }

      return {
        ok: true,
        notifications: (data.notifications || []) as NotificationItem[],
        unreadCount: Number(data.unread_count || 0),
        totalCount: Number(data.total_count ?? (data.notifications?.length || 0)),
        hasMore: Boolean(data.has_more),
      };
    },
    [enabled]
  );

  const pollNotificationsTick = useCallback(
    async (signal: AbortSignal): Promise<PollTickOutcome> => {
      const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      if (!token || !enabled || unauthorizedHandledRef.current) {
        return { status: "stop" };
      }

      const currentLoaded = notificationsCountRef.current;
      const limit = currentLoaded > PAGE_SIZE ? Math.min(100, currentLoaded) : PAGE_SIZE;

      try {
        if (!hasLoadedRef.current) {
          setLoading(true);
        }
        setError("");
        const result = await runNotificationRequest({
          limit,
          offset: 0,
          signal,
        });
        if (!result || signal.aborted) {
          return { status: "stop" };
        }

        if (!result.ok) {
          if (result.status === 401) {
            handleUnauthorizedOnce("Your session has expired. Please log in again.");
            return { status: "stop" };
          }
          // Preserve credentials on resource-level 403 while stopping repetitive polling.
          if (result.status === 403) {
            return { status: "stop" };
          }
          if (result.status === 429) {
            if (result.error) setError(result.error);
            return { status: "rate_limited", retryAfterHeader: result.retryAfterHeader };
          }
          if (result.error) setError(result.error);
          return { status: "error", retryable: result.status >= 500 || result.status === 0 };
        }

        hasLoadedRef.current = true;
        notificationsCountRef.current = result.notifications.length;
        setNotifications(result.notifications);
        setUnreadCount(result.unreadCount);
        setTotalCount(result.totalCount);
        setHasMore(result.hasMore);
        return { status: "ok" };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return { status: "ok" };
        }
        setError("Unable to load notifications.");
        return { status: "error", retryable: true };
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [enabled, handleUnauthorizedOnce, runNotificationRequest]
  );

  const fetchNotifications = useCallback(async () => {
    if (!enabled || unauthorizedHandledRef.current) return;
    pollerRef.current?.triggerNow();
  }, [enabled]);

  const loadMoreNotifications = useCallback(async () => {
    if (!enabled || loadingMore || !hasMore || unauthorizedHandledRef.current) return;
    const offset = notificationsCountRef.current;

    try {
      setLoadingMore(true);
      const result = await runNotificationRequest({
        limit: PAGE_SIZE,
        offset,
      });
      if (!result) return;
      if (!result.ok) {
        if (result.status === 401) {
          handleUnauthorizedOnce("Your session has expired. Please log in again.");
          return;
        }
        if (result.error) setError(result.error);
        return;
      }
      const nextItems = result.notifications;
      setNotifications((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        const merged = [...prev, ...nextItems.filter((n) => !seen.has(n.id))];
        notificationsCountRef.current = merged.length;
        return merged;
      });
      setUnreadCount(result.unreadCount);
      setTotalCount(result.totalCount);
      setHasMore(result.hasMore);
    } catch {
      setError("Unable to load older notifications.");
    } finally {
      setLoadingMore(false);
    }
  }, [enabled, handleUnauthorizedOnce, hasMore, loadingMore, runNotificationRequest]);

  useEffect(() => {
    if (!enabled) {
      pollerRef.current?.stop();
      pollerRef.current = null;
      return;
    }

    unauthorizedHandledRef.current = false;
    const poller = createAdaptivePoller({
      intervalMs: 15000,
      baseBackoffMs: 15000,
      runImmediately: true,
      minVisibilityGapMs: 0,
      onPoll: pollNotificationsTick,
    });
    pollerRef.current = poller;
    poller.start();

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        poller.triggerNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
      if (pollerRef.current === poller) {
        pollerRef.current = null;
      }
    };
  }, [enabled, pollNotificationsTick]);

  const markAsRead = useCallback(async (notificationId: number): Promise<{ success: boolean; message?: string }> => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return { success: false, message: "Authentication required." };

    try {
      const res = await fetch(`${API_URL}/api/notifications/${notificationId}/read`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        return { success: false, message: data.message || "Failed to mark notification as read." };
      }

      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
      setUnreadCount(Number(data.unread_count ?? 0));
      return { success: true };
    } catch {
      return { success: false, message: "Unable to connect to server." };
    }
  }, []);

  const markAllAsRead = useCallback(async (): Promise<{ success: boolean; message?: string }> => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return { success: false, message: "Authentication required." };

    try {
      const res = await fetch(`${API_URL}/api/notifications/read-all`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        return { success: false, message: data.message || "Failed to mark all notifications as read." };
      }

      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadCount(0);
      return { success: true };
    } catch {
      return { success: false, message: "Unable to connect to server." };
    }
  }, []);

  return {
    notifications,
    unreadCount,
    totalCount,
    hasMore,
    loading,
    loadingMore,
    error,
    fetchNotifications,
    loadMoreNotifications,
    markAsRead,
    markAllAsRead,
  };
}
