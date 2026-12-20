// Static import/export specifiers in compiled JS, for verify-runtime-deps.mjs.
// A regex, not a parser: `(?<![.\w$])` keeps dotted identifiers such as the
// audit action "system.license.import" from reading as an import statement
// (`\b` alone matches right after the dot and swallowed the rest of the file).
export const staticSpecifiers = (source) => {
  const found = [];
  const pattern =
    /(?<![.\w$])(?:import|export)\b(?:(?!;)[\s\S])*?\bfrom\s*["']([^"']+)["']|(?<![.\w$])import\s*["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern))
    found.push(match[1] ?? match[2]);
  return found;
};
