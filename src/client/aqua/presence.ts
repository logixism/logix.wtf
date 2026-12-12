// Live presence on the homepage: the media player's LCD (what I'm listening to / playing, with elapsed time
// and a seek bar), the avatars, and the status (the display picture's frame colour, and in MSN). The server
// renders the first state (data-presence on the LCD); /api/presence streams updates.
import { getActivityPresentation } from "../../shared/activity-presentation";
import { STATUS_LABELS, lcdTotal } from "../../shared/presence-display";
import type { PresenceView } from "../../shared/types";
import { safeHttpUrl } from "../../shared/url";
import { connectToPresenceEvents } from "../presence-events";

const lcd = document.querySelector<HTMLElement>("[data-presence]")!;
const get = <T extends Element = HTMLElement>(selector: string): T => lcd.querySelector<T>(selector)!;
const art = get<HTMLImageElement>("[data-act-art]");
const active = get("[data-active]");
const idle = get("[data-idle]");
const icon = get("[data-act-icon]");
const label = get("[data-act-label]");
const name = get("[data-act-name]");
const details = get("[data-act-details]");
const progress = get("[data-act-progress]");
const elapsed = get("[data-act-elapsed]");
const total = get("[data-act-total]");
const link = get<HTMLAnchorElement>("[data-act-link]");
// the display picture's frame, coloured by the status, and its caption for screen readers
const frame = document.querySelector<HTMLElement>("[data-status-frame]")!;
const statusText = document.querySelector<HTMLElement>("[data-status-text]")!;
const statusLabel = document.querySelector<HTMLElement>("[data-status-label]")!;
const avatars = document.querySelectorAll<HTMLImageElement>("img[data-avatar]");

let presence = JSON.parse(lcd.dataset.presence!) as PresenceView;

// the parts that move with the clock: elapsed time and the seek bar
const tick = (): void => {
  const view = getActivityPresentation(presence);
  elapsed.textContent = view.elapsed;
  total.textContent = lcdTotal(view);
  const seekable = view.showProgress && view.progressMode === "determinate";
  progress.hidden = !seekable;
  if (seekable) progress.style.setProperty("--p", String(view.progressValue / 100));
};

const render = (): void => {
  const view = getActivityPresentation(presence);
  active.hidden = !view.active;
  idle.hidden = view.active;
  icon.textContent = view.icon;
  label.textContent = view.label;
  name.textContent = view.name;
  details.textContent = view.details ?? "";
  art.hidden = view.imageUrl === undefined;
  if (view.imageUrl !== undefined && art.src !== view.imageUrl) art.src = view.imageUrl;
  link.hidden = view.href === undefined;
  if (view.href !== undefined) link.href = view.href;
  else link.removeAttribute("href");
  const avatar = safeHttpUrl(view.avatarUrl);
  if (avatar !== undefined) for (const img of avatars) if (img.src !== avatar) img.src = avatar;

  const status = presence.status;
  statusText.hidden = statusLabel.hidden = status === undefined;
  if (status === undefined) {
    delete frame.dataset.status;
    frame.removeAttribute("title");
  } else {
    frame.dataset.status = status;
    frame.title = statusText.textContent = STATUS_LABELS[status];
    statusLabel.textContent = `(${STATUS_LABELS[status]})`;
  }
  tick();
};

render();
setInterval(tick, 1000);
connectToPresenceEvents({
  onPresence(next) {
    presence = next;
    render();
  },
  onError(error) {
    console.error("Could not apply live presence update", error);
  },
});
