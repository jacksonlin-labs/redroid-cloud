/**
 * Logcat and shell are the two tools most likely to hand back more than an
 * agent can hold. Both are bounded here, and both say so in the text rather
 * than trailing off: an agent that cannot tell truncation from the end of the
 * output will draw conclusions from a fragment.
 */

export interface BoundedText {
  text: string;
  truncated: boolean;
  omittedLines: number;
}

export const DEFAULT_MAX_CHARS = 40_000;

export function boundText(
  value: string,
  maxChars: number = DEFAULT_MAX_CHARS,
): BoundedText {
  if (value.length <= maxChars)
    return { text: value, truncated: false, omittedLines: 0 };
  // Keep the tail: logcat and command output both put the interesting part
  // last, and a head-biased cut would reliably discard the failure.
  const kept = value.slice(value.length - maxChars);
  const boundary = kept.indexOf("\n");
  const aligned = boundary >= 0 ? kept.slice(boundary + 1) : kept;
  const omitted = value.slice(0, value.length - aligned.length);
  const omittedLines = omitted.split("\n").length - 1;
  return {
    text: `[已截断：省略开头 ${omittedLines} 行，只保留最后 ${aligned.length} 个字符]\n${aligned}`,
    truncated: true,
    omittedLines,
  };
}
