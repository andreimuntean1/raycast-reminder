import { execFileSync } from "node:child_process";
import { labelFor } from "./paths";

export type Exec = (file: string, args: string[]) => void;

const defaultExec: Exec = (file, args) => {
  execFileSync(file, args, { stdio: "ignore" }); // S2: arg array, no shell
};

function currentUid(uid?: number): number {
  if (typeof uid === "number") return uid;
  const fn = process.getuid; // undefined on non-POSIX; always present on macOS
  return fn ? fn.call(process) : 0;
}

export function guiDomain(uid?: number): string {
  return `gui/${currentUid(uid)}`;
}

export function bootstrap(plistPath: string, exec: Exec = defaultExec, uid?: number): void {
  exec("launchctl", ["bootstrap", guiDomain(uid), plistPath]);
}

export function bootout(id: string, exec: Exec = defaultExec, uid?: number): void {
  // labelFor throws on a non-UUID id (S4-adjacent hardening).
  exec("launchctl", ["bootout", `${guiDomain(uid)}/${labelFor(id)}`]);
}
