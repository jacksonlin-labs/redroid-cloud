import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { staticSpecifiers } from "./static-specifiers.mjs";

const root = process.cwd();
const thirdPartyOnly = process.argv.includes("--third-party-only");
const apiPackagePath = join(root, "apps/platform-api/package.json");
const apiPackage = JSON.parse(readFileSync(apiPackagePath, "utf8"));

const packageNameOf = (specifier) => {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return specifier;
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return `${scope}/${name}`;
  }
  return specifier.split("/")[0];
};

const workspaceNames = new Set();
const collectWorkspace = (manifestPath, seen = new Set()) => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (!name.startsWith("@redroid/") || !String(spec).startsWith("workspace:"))
      continue;
    workspaceNames.add(name);
    if (seen.has(name)) continue;
    seen.add(name);
    collectWorkspace(
      join(root, "packages", name.slice("@redroid/".length), "package.json"),
      seen,
    );
  }
};
collectWorkspace(apiPackagePath);

const missing = new Set();
const remember = (specifier) => {
  const name = packageNameOf(specifier);
  if (thirdPartyOnly && workspaceNames.has(name)) return;
  missing.add(name);
};

const resolveFrom = (parentFile, specifier) => {
  try {
    return createRequire(parentFile).resolve(specifier);
  } catch {
    remember(specifier);
    return null;
  }
};

for (const [name, spec] of Object.entries(apiPackage.dependencies ?? {})) {
  if (thirdPartyOnly && String(spec).startsWith("workspace:")) continue;
  resolveFrom(apiPackagePath, name);
}

const shouldWalk = (resolved) => {
  if (!resolved.endsWith(".js") || !resolved.startsWith(root)) return false;
  const marker = "/node_modules/";
  const at = resolved.lastIndexOf(marker);
  if (at === -1) return true;
  return resolved.slice(at + marker.length).startsWith("@redroid/");
};

if (!thirdPartyOnly) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const specifier of staticSpecifiers(source)) {
      if (specifier.startsWith("node:")) continue;
      const resolved = resolveFrom(file, specifier);
      if (resolved && shouldWalk(resolved)) walk(resolved);
    }
  };
  for (const entry of [
    "apps/platform-api/dist/server.js",
    "apps/platform-api/dist/automation/worker.js",
  ])
    walk(join(root, entry));
}

if (missing.size > 0) {
  for (const name of [...missing].sort())
    process.stdout.write(`missing package: ${name}\n`);
  process.exit(1);
}

process.stdout.write(
  thirdPartyOnly
    ? "third-party dependencies resolved\n"
    : "runtime dependencies resolved\n",
);
