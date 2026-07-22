import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

const DEFAULT_CANDIDATES = ["/opt/homebrew/bin/terminal-notifier", "/usr/local/bin/terminal-notifier"];

export function resolveTerminalNotifier(
  candidates: string[] = DEFAULT_CANDIDATES,
  which: (name: string) => string = (name) => execFileSync("which", [name], { encoding: "utf8" }).trim(),
): string {
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  try {
    const found = which("terminal-notifier");
    if (found) return found;
  } catch { /* fall through to the hard error below */ }
  throw new Error("terminal-notifier not found. Install with: brew install terminal-notifier");
}
