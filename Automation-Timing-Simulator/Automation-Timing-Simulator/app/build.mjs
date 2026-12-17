// Builds the desktop app into dist-app/: main process, preload bridge and the window (renderer).
//   node app/build.mjs
import { build as esbuild } from "esbuild";
import { build as vite } from "vite";
import { rmSync } from "node:fs";

rmSync("dist-app", { recursive: true, force: true });

const common = { bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], sourcemap: false, logLevel: "warning" };
await esbuild({ ...common, entryPoints: ["app/main.ts"], outfile: "dist-app/main.cjs" });
await esbuild({ ...common, entryPoints: ["app/preload.ts"], outfile: "dist-app/preload.cjs" });
await vite({ configFile: "app/vite.config.mjs", logLevel: "warn" });
console.log("Built dist-app/");
