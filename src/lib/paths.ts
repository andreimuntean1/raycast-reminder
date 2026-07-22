import { homedir } from "node:os";
import { join } from "node:path";

// Overridable so tests can isolate to a temp dir and never touch real user data.
export const SUPPORT_DIR =
  process.env.RAYCAST_REMINDER_SUPPORT_DIR ??
  join(homedir(), "Library", "Application Support", "raycast-reminder");
export const STORE_PATH = join(SUPPORT_DIR, "reminders.json");
export const LOCK_PATH = join(SUPPORT_DIR, "reminders.json.lock"); // used as a lock *directory*
export const LAUNCH_AGENTS_DIR = join(homedir(), "Library", "LaunchAgents");

export const LABEL_PREFIX = "dev.andreimuntean.raycastreminder";
export const NOTIFIER_BUNDLE_ID = "dev.andreimuntean.raycastreminder.notifier";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string): boolean => UUID_RE.test(s);

export function labelFor(id: string): string {
  if (!isUuid(id)) throw new Error(`refusing to build label for non-UUID id: ${id}`);
  return `${LABEL_PREFIX}.${id}`;
}

export function plistPathFor(id: string): string {
  return join(LAUNCH_AGENTS_DIR, `${labelFor(id)}.plist`);
}
