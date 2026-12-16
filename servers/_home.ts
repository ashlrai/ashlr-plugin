import { homedir } from "node:os";

/** `$HOME`, falling back to `os.homedir()`. Re-read on every call so tests can swap HOME. */
export function home(): string {
  return process.env.HOME ?? homedir();
}

/** Like `home()`, but `ASHLR_HOME_OVERRIDE` wins and empty values fall through. */
export function homeWithOverride(): string {
  return process.env.ASHLR_HOME_OVERRIDE?.trim() || process.env.HOME || homedir();
}
