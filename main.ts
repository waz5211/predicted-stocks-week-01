// Sandbox entrypoint for predicted-stocks-week-01.
//
// The scoring sandbox runs this file as /bot/main.ts with no network.
// Its only job is to copy the committed PREDICTED.json (the predicted.gg
// agent registration receipt) into /output so the grader can read it.
// Written in plain JavaScript-compatible syntax so Node can run it
// directly for local testing despite the .ts extension.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

// Prefer the sandbox location; fall back to beside this script locally.
const source = existsSync("/bot/PREDICTED.json")
  ? "/bot/PREDICTED.json"
  : join(scriptDir, "PREDICTED.json");

// OUTPUT_DIR override exists for local tests; sandbox default is /output.
const outputDir = process.env.OUTPUT_DIR || "/output";

mkdirSync(outputDir, { recursive: true });
copyFileSync(source, join(outputDir, "PREDICTED.json"));
console.log("copied PREDICTED.json to " + join(outputDir, "PREDICTED.json"));
