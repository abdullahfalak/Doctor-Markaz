"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import type { NotificationItem } from "@/components/NotificationBell";

export function useNotifications(enabled: boolean) {
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const hasLoadedRef = useRef(false);

  const fetchNotifications = useCallback(async () => {
    const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token || !enabled) return;

    try {
      if (!hasLoadedRef.current) {
        setLoading(true);
      }
      setError("");
      const res = await fetch(`${API_URL}/api/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        if (res.status !== 401 && res.status !== 403) {
          const data = await res.json().catch(() => ({}));
          setError(data.message || "Failed to load notifications.");
        }
        return;
      }

      const data = await res.json();
      if (data.success) {
        hasLoadedRef.current = true;
        setNotifications(data.notifications || []);
        setUnreadCount(Number(data.unread_count || 0));
      }
    } catch {
      setError("Unable to load notifications.");
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    fetchNotifications();

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchNotifications();
      }
    }, 15000);

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        fetchNotifications();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, fetchNotifications]);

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
    loading,
    error,
    fetchNotifications,
    markAsRead,
    markAllAsRead,
  };
}
