// Copies the in-browser stand-in engine from the Meridian app (../src) into this site, so the
// site builds and deploys on its own. Run `npm run engine:sync` after changing those files.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, "../../src");
const to = join(here, "../src/engine");
const files = ["sim/types.ts", "sim/sealanes.ts", "sim/world.ts", "sim/scenarios.ts", "sim/engine.ts", "sim/interpret.ts", "scene.ts", "estimate.ts", "story.ts", "ui/Snow.tsx"];
const banner = "// Copied from the Meridian app by scripts/sync-engine.mjs. Edit the original, then sync.\n";

for (const file of files) {
  let text = readFileSync(join(from, file), "utf8");
  // The story only needs the shape of a war theatre, not the three.js layer that draws it.
  text = text.replace("from './globe/war'", "from './theatre'");
  const out = join(to, file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, (file.endsWith(".tsx") ? '"use client";\n' : "") + banner + text);
}
console.log(`synced ${files.length} files`);
