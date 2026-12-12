import type { ActivityPresentation } from "./activity-presentation";
import type { DiscordStatus } from "./types";

// Discord's statuses, worded the MSN way
export const STATUS_LABELS: Record<DiscordStatus, string> = {
  online: "Online",
  idle: "Away",
  dnd: "Busy",
  offline: "Offline",
};

// what follows the elapsed time on the media player's LCD: the track length, or "ago" for a past activity
export function lcdTotal(view: ActivityPresentation): string {
  if (view.total !== undefined) return `/ ${view.total}`;
  return view.timeSuffix === "ago" ? "ago" : "";
}
