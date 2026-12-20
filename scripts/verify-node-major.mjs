const expected = Number.parseInt(process.argv[2] ?? "", 10);
const actual = Number.parseInt(process.versions.node.split(".")[0] ?? "", 10);

if (!Number.isInteger(expected)) {
  console.error("usage: node scripts/verify-node-major.mjs <major>");
  process.exit(2);
}

if (actual !== expected) {
  console.error(
    `Node.js ${expected}.x is required; current runtime is ${process.version}.`,
  );
  process.exit(1);
}

console.log(`Node.js runtime boundary verified: ${process.version}`);
