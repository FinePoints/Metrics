#!/usr/bin/env node
// Usage: node scripts/bump-version.cjs <new-version>  (e.g. 1.3.34)
const fs = require("fs");
const path = require("path");

const next = process.argv[2];
if (!next || !/^\d+\.\d+\.\d+$/.test(next)) {
  console.error("Usage: node scripts/bump-version.cjs <major.minor.patch>");
  process.exit(1);
}

const root = path.resolve(__dirname, "..");
const files = [
  "access.html",
  "admin.html",
  "admin.js",
  "display.html",
  "display.js",
  "display.webmanifest",
  "index.html",
  "site.webmanifest",
  "studio.js",
  "sw.js"
];

const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const match = sw.match(/slide-metrics-v(\d+\.\d+\.\d+)/);
if (!match) {
  console.error("Could not detect current version from sw.js");
  process.exit(1);
}
const current = match[1];
if (current === next) {
  console.log(`Already at v${next}`);
  process.exit(0);
}

let total = 0;
for (const rel of files) {
  const full = path.join(root, rel);
  const src = fs.readFileSync(full, "utf8");
  const count = src.split(current).length - 1;
  if (!count) {
    console.error(`Expected v${current} in ${rel}, found 0 occurrences`);
    process.exit(1);
  }
  fs.writeFileSync(full, src.split(current).join(next), "utf8");
  total += count;
  console.log(`Updated ${rel} (${count})`);
}
console.log(`Bumped v${current} -> v${next} across ${files.length} files (${total} replacements).`);
