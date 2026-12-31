"use client";

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { API_URL } from "./api";

export type TrackingLocationEvent = {
  assignmentId: number;
  latitude: number;
  longitude: number;
  updated_at?: string;
};

export type TrackingStatusEvent = {
  assignmentId: number;
  status: string;
  rider_reassigned?: boolean;
  rider_latitude?: number | null;
  rider_longitude?: number | null;
  rider_location_updated_at?: string | null;
  patient_location_shared?: boolean;
  destination_latitude?: number | null;
  destination_longitude?: number | null;
};

export type TrackingConsentRevokedEvent = {
  assignmentId: number;
  patient_location_shared: boolean;
};

export function useDeliveryTrackingSocket({
  activeAssignmentIds,
  enabled,
  onLocationUpdate,
  onStatusUpdate,
  onTrackingStopped,
  onConsentRevoked,
}: {
  activeAssignmentIds: number[];
  enabled: boolean;
  onLocationUpdate: (evt: TrackingLocationEvent) => void;
  onStatusUpdate: (evt: TrackingStatusEvent) => void;
  onTrackingStopped: (evt: TrackingStatusEvent) => void;
  onConsentRevoked?: (evt: TrackingConsentRevokedEvent) => void;
}) {
  const [socketStatus, setSocketStatus] = useState<
    "idle" | "connecting" | "connected" | "fallback"
  >("idle");
  const joinedIdsRef = useRef<Set<number>>(new Set());

  const locationCbRef = useRef(onLocationUpdate);
  const statusCbRef = useRef(onStatusUpdate);
  const stoppedCbRef = useRef(onTrackingStopped);
  const consentRevokedCbRef = useRef(onConsentRevoked);

  useEffect(() => {
    locationCbRef.current = onLocationUpdate;
    statusCbRef.current = onStatusUpdate;
    stoppedCbRef.current = onTrackingStopped;
    consentRevokedCbRef.current = onConsentRevoked;
  }, [onLocationUpdate, onStatusUpdate, onTrackingStopped, onConsentRevoked]);

  const idsKey = activeAssignmentIds
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b)
    .join(",");

  useEffect(() => {
    if (!enabled || !idsKey || typeof window === "undefined") {
      void Promise.resolve().then(() => setSocketStatus("idle"));
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      void Promise.resolve().then(() => setSocketStatus("idle"));
      return;
    }

    const ids = idsKey
      .split(",")
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return;

    const isLocalHost =
      API_URL.includes("localhost") || API_URL.includes("127.0.0.1");

    void Promise.resolve().then(() => setSocketStatus("connecting"));

    const socket: Socket = io(`${API_URL}/delivery-tracking`, {
      path: "/socket.io",
      transports: isLocalHost ? ["websocket", "polling"] : ["websocket"],
      upgrade: isLocalHost,
      auth: { token },
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 2000,
    });

    const currentJoined = joinedIdsRef.current;

    socket.on("connect", () => {
      setSocketStatus("connected");
      ids.forEach((assignmentId) => {
        socket.emit(
          "tracking:join",
          { assignmentId },
          (ack?: { ok?: boolean; code?: string }) => {
            if (ack?.ok) {
              currentJoined.add(assignmentId);
            } else if (ack?.code === "TRACKING_UNAVAILABLE") {
              setSocketStatus("fallback");
            }
          }
        );
      });
    });

    socket.on("connect_error", () => {
      setSocketStatus("fallback");
    });

    socket.on("disconnect", () => {
      currentJoined.clear();
      setSocketStatus("fallback");
    });

    socket.on("tracking:location", (payload: TrackingLocationEvent) => {
      if (
        payload &&
        Number.isInteger(Number(payload.assignmentId)) &&
        typeof payload.latitude === "number" &&
        typeof payload.longitude === "number"
      ) {
        locationCbRef.current(payload);
      }
    });

    socket.on("tracking:status", (payload: TrackingStatusEvent) => {
      if (payload && Number.isInteger(Number(payload.assignmentId))) {
        statusCbRef.current(payload);
      }
    });

    socket.on("tracking:stopped", (payload: TrackingStatusEvent) => {
      if (payload && Number.isInteger(Number(payload.assignmentId))) {
        currentJoined.delete(Number(payload.assignmentId));
        stoppedCbRef.current(payload);
      }
    });

    socket.on("tracking:consent_revoked", (payload: TrackingConsentRevokedEvent) => {
      if (payload && Number.isInteger(Number(payload.assignmentId))) {
        consentRevokedCbRef.current?.(payload);
      }
    });

    return () => {
      currentJoined.forEach((assignmentId) => {
        if (socket.connected) {
          socket.emit("tracking:leave", { assignmentId });
        }
      });
      currentJoined.clear();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [enabled, idsKey]);

  return { socketStatus };
}
