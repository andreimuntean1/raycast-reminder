const SCHEME = "raycast-x"; // Raycast 2.0 Beta; see SPEC.md §17 for the GA-rename risk
const EXTENSION_PATH = "extensions/andreimuntean/raycast-reminder/fire-reminder";

export function buildFireDeepLink(id: string, opts: { missed?: boolean } = {}): string {
  const args: Record<string, string> = { id };
  if (opts.missed) args.missed = "1";
  return `${SCHEME}://${EXTENSION_PATH}?arguments=${encodeURIComponent(JSON.stringify(args))}`;
}
