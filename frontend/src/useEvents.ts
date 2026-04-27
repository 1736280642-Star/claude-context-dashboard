import { useEffect } from "react";
import type { DashboardEvent } from "@dashboard/shared";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:3001";

export function useEvents(
  onEvent: (event: DashboardEvent) => void,
  onConnectionChange?: (connected: boolean) => void
) {
  useEffect(() => {
    const source = new EventSource(`${API_BASE}/events`);

    source.onopen = () => onConnectionChange?.(true);
    source.onerror = () => onConnectionChange?.(false);

    source.onmessage = (message) => {
      try {
        const parsed = JSON.parse(message.data) as DashboardEvent;
        onEvent(parsed);
      } catch {
        // ignore invalid payloads
      }
    };

    return () => {
      source.close();
      onConnectionChange?.(false);
    };
  }, [onConnectionChange, onEvent]);
}
