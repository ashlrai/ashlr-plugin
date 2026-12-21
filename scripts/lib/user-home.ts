import { homedir, platform } from "node:os";
import { ashlrDir } from "../../servers/_ashlr-config.ts";
import { CliError } from "./cli-errors.ts";

/**
 * Directory that holds `~/.ashlr`.
 * Windows prefers USERPROFILE. os.homedir() ignores HOME there.
 * macOS and Linux prefer HOME.
 * `osPlatform` is an argument so tests can cover both without a Windows machine.
 */
export function userHome(env: NodeJS.ProcessEnv = process.env, osPlatform = platform()): string {
  const home = osPlatform === "win32"
    ? env.USERPROFILE || env.HOME || homedir()
    : env.HOME || env.USERPROFILE || homedir();
  if (!home || home === "~") {
    throw new CliError({
      what: "Could not resolve the user home directory",
      why: "HOME (USERPROFILE on Windows) is unset or empty, and the operating system did not report one",
      fix: "set it for this shell, for example: export HOME=\"$HOME\" (Windows: set USERPROFILE=C:\\Users\\<you>), then run this again",
    });
  }
  return home;
}

/** `~/.ashlr` for the resolved user home. */
export function userAshlrDir(): string {
  return ashlrDir(userHome());
}
