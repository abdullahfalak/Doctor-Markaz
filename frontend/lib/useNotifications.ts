"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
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
      error: string;
    };

export function useNotifications(enabled: boolean) {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const hasLoadedRef = useRef(false);
  const notificationsCountRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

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
        if (res.status !== 401 && res.status !== 403) {
          const data = await res.json().catch(() => ({}));
          return { ok: false, error: data.message || "Failed to load notifications." };
        }
        return { ok: false, error: "" };
      }

      const data = await res.json();
      if (!data.success) {
        return { ok: false, error: data.message || "Failed to load notifications." };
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

  const fetchNotifications = useCallback(async () => {
    const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token || !enabled) return;

    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;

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
        signal: controller.signal,
      });
      if (!result || controller.signal.aborted) return;

      if (!result.ok) {
        if (result.error) setError(result.error);
        return;
      }

      hasLoadedRef.current = true;
      notificationsCountRef.current = result.notifications.length;
      setNotifications(result.notifications);
      setUnreadCount(result.unreadCount);
      setTotalCount(result.totalCount);
      setHasMore(result.hasMore);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError("Unable to load notifications.");
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [enabled, runNotificationRequest]);

  const loadMoreNotifications = useCallback(async () => {
    if (!enabled || loadingMore || !hasMore) return;
    const offset = notificationsCountRef.current;

    try {
      setLoadingMore(true);
      const result = await runNotificationRequest({
        limit: PAGE_SIZE,
        offset,
      });
      if (!result) return;
      if (!result.ok) {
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
  }, [enabled, hasMore, loadingMore, runNotificationRequest]);

  useEffect(() => {
    if (!enabled) return;

    let active = true;
    const controller = new AbortController();

    void runNotificationRequest({
      limit: PAGE_SIZE,
      offset: 0,
      signal: controller.signal,
    })
      .then((result) => {
        if (!active || !result) return;
        if (!result.ok) {
          if (result.error) setError(result.error);
          return;
        }
        hasLoadedRef.current = true;
        notificationsCountRef.current = result.notifications.length;
        setNotifications(result.notifications);
        setUnreadCount(result.unreadCount);
        setTotalCount(result.totalCount);
        setHasMore(result.hasMore);
      })
      .catch((err) => {
        if (!active || (err instanceof DOMException && err.name === "AbortError")) return;
        setError("Unable to load notifications.");
      });

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchNotifications();
      }
    }, 15000);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void fetchNotifications();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      controller.abort();
      activeControllerRef.current?.abort();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, fetchNotifications, runNotificationRequest]);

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
