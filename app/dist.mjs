// Builds the Windows installer into release/:  npm run dist
// The installer file name carries the app version, e.g. Automation-Timing-Simulator-Setup-00.07.00.exe
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { appVersion } = JSON.parse(readFileSync("package.json", "utf8"));
const run = (cmd, env = {}) => execSync(cmd, { stdio: "inherit", env: { ...process.env, ...env } });
run("node app/build.mjs");
run("npx electron-builder --win --x64 --publish never", { APP_VERSION: appVersion });
console.log(`\nInstaller: release/Automation-Timing-Simulator-Setup-${appVersion}.exe`);
