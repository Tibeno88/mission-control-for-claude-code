import { useEffect, useState } from "react";
import { fmtClock } from "../lib/format";
import type { NotifPermission } from "../lib/useNotifications";
import type { FleetSession, PlannotatorSessionInfo } from "../types";
import { type MainView, NavMenu, VIEWS } from "./NavMenu";
import { PlannotatorIndicator } from "./PlannotatorPanel";

function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export type { MainView };

interface HeaderProps {
  connected: boolean;
  fleet: FleetSession[];
  plannotator: PlannotatorSessionInfo[];
  notifPermission: NotifPermission;
  view: MainView;
  onViewChange: (view: MainView) => void;
}

export function Header({
  connected,
  fleet,
  plannotator,
  notifPermission,
  view,
  onViewChange,
}: HeaderProps) {
  const now = useClock();
  const currentLabel = VIEWS.find((entry) => entry.value === view)?.label;
  const busy = fleet.filter((s) => s.status === "busy").length;
  const waiting = fleet.filter((s) => s.status === "waiting").length;
  const idle = fleet.filter((s) => s.status === "idle").length;
  const date = now
    .toLocaleDateString("fr-FR", {
      weekday: "short",
      day: "2-digit",
      month: "short",
    })
    .toUpperCase();

  return (
    <header className="header">
      <div className="header-brand">
        <NavMenu view={view} onViewChange={onViewChange} />
        <div className="header-titles">
          <h1>
            MISSION CONTROL<span className="header-sep"> // </span>CLAUDE CODE
          </h1>
          <p className="header-sub">{currentLabel}</p>
        </div>
      </div>
      <div className="header-status">
        <div className="counts mono">
          <span className="count busy">{busy} RUN</span>
          <span className={`count waiting ${waiting > 0 ? "alert" : ""}`}>
            {waiting} WAIT
          </span>
          <span className="count idle">{idle} READY</span>
          <PlannotatorIndicator sessions={plannotator} />
        </div>
        <div className="clock mono">
          <span className="clock-time">{fmtClock(now)}</span>
          <span className="clock-date">{date}</span>
        </div>
        <div
          className={`uplink mono ${connected ? "on" : "off"}`}
          role="status"
          aria-label={connected ? "Uplink en ligne" : "Uplink perdu"}
        >
          <span className="led" aria-hidden="true" />
          <span className="uplink-label">
            {connected ? "UPLINK ONLINE" : "UPLINK LOST"}
          </span>
        </div>
        {notifPermission !== "unsupported" && (
          <div
            className={`notif-bell ${notifPermission}`}
            title={
              notifPermission === "granted"
                ? "Notifications activées"
                : notifPermission === "denied"
                  ? "Notifications bloquées — autoriser dans les réglages du navigateur"
                  : "Notifications non activées"
            }
            aria-label={`Notifications : ${notifPermission}`}
          >
            {/* Bell icon — slash overlay when denied */}
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 16a2 2 0 0 0 2-2H6a2 2 0 0 0 2 2zm6-4v-1l-1-1V7a5 5 0 0 0-4-4.9V1a1 1 0 1 0-2 0v1.1A5 5 0 0 0 3 7v3l-1 1v1h12z" />
              {notifPermission === "denied" && (
                <line
                  x1="1"
                  y1="1"
                  x2="15"
                  y2="15"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              )}
            </svg>
          </div>
        )}
      </div>
    </header>
  );
}
