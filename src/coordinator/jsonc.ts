/**
 * Parses configuration JSON with comments and trailing commas by removing those
 * extensions without evaluating code or altering quoted string contents.
 */

/** Strip comments and trailing commas without touching quoted strings. No evaluation. */
export function parseJsonc(content: string): unknown {
  const chars = content.split("");
  const commas: number[] = [];
  let quoted = false;
  for (let i = 0; i < chars.length; i++) {
    const char = content[i];
    if (quoted) {
      if (char === "\\") i++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === ",") commas.push(i);
    if (char !== "/") continue;
    if (content[i + 1] === "/") {
      while (i < chars.length && content[i] !== "\n" && content[i] !== "\r") chars[i++] = " ";
      i--;
    } else if (content[i + 1] === "*") {
      chars[i++] = " ";
      chars[i++] = " ";
      while (i < chars.length && !(content[i] === "*" && content[i + 1] === "/")) {
        if (content[i] !== "\n" && content[i] !== "\r") chars[i] = " ";
        i++;
      }
      if (i >= chars.length) throw new Error("Unterminated JSONC comment.");
      chars[i] = chars[i + 1] = " ";
      i++;
    }
  }
  for (const comma of commas) {
    let previous = comma - 1;
    while (previous >= 0 && /[ \t\r\n]/.test(chars[previous]!)) previous--;
    let next = comma + 1;
    while (next < chars.length && /[ \t\r\n]/.test(chars[next]!)) next++;
    if (previous >= 0 && !["[", "{", ",", ":"].includes(chars[previous]!)
      && (chars[next] === "}" || chars[next] === "]")) chars[comma] = " ";
  }
  return JSON.parse(chars.join(""));
}
