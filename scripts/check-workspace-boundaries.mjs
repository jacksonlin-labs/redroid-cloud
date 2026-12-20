import { readFileSync } from "node:fs";

const manifests = [
  "apps/cli/package.json",
  "apps/web/package.json",
  "apps/platform-api/package.json",
  "apps/redroid-bridge/package.json",
  "packages/mcp-tools/package.json",
  "packages/device-port/package.json",
  "packages/shared/package.json",
  "packages/controller-client/package.json",
  "packages/redroid-contract/package.json",
  "packages/ui-automation/package.json",
];

const packages = new Map(
  manifests.map((path) => {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    return [manifest.name, { path, manifest }];
  }),
);

const failures = [];

for (const [name, entry] of packages) {
  const dependencies = Object.keys(entry.manifest.dependencies ?? {});

  if (
    entry.path.startsWith("packages/") &&
    dependencies.some((value) => packages.get(value)?.path.startsWith("apps/"))
  ) {
    failures.push(`${name}: packages must not depend on apps`);
  }

  for (const dependency of dependencies.filter((value) =>
    value.startsWith("@redroid/"),
  )) {
    if (!packages.has(dependency)) {
      failures.push(`${name}: unknown workspace dependency ${dependency}`);
    }
  }
}

const expected = new Map([
  ["@redroid/cli", ["@redroid/mcp-tools", "@redroid/shared"]],
  ["@redroid/device-port", []],
  [
    "@redroid/mcp-tools",
    ["@redroid/device-port", "@redroid/shared", "@redroid/ui-automation"],
  ],
  ["@redroid/ui-automation", ["@redroid/device-port"]],
  ["@redroid/web", ["@redroid/shared", "@redroid/ui-automation"]],
  [
    "@redroid/platform-api",
    [
      "@redroid/controller-client",
      "@redroid/mcp-tools",
      "@redroid/shared",
      "@redroid/redroid-contract",
      "@redroid/ui-automation",
    ],
  ],
  [
    "@redroid/redroid-bridge",
    ["@redroid/device-port", "@redroid/redroid-contract"],
  ],
]);

for (const [name, dependencies] of expected) {
  const actual = Object.keys(packages.get(name).manifest.dependencies ?? {})
    .filter((dependency) => dependency.startsWith("@redroid/"))
    .sort();
  if (actual.join("\n") !== dependencies.sort().join("\n")) {
    failures.push(
      `${name}: expected [${dependencies.join(", ")}], got [${actual.join(", ")}]`,
    );
  }
}

for (const name of [
  "@redroid/web",
  "@redroid/platform-api",
  "@redroid/shared",
  "@redroid/controller-client",
  "@redroid/redroid-bridge",
  "@redroid/redroid-contract",
]) {
  if (packages.get(name).manifest.engines.node !== ">=22 <23") {
    failures.push(`${name}: Node engine must remain >=22 <23`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log("Workspace dependency and Node runtime boundaries verified.");
