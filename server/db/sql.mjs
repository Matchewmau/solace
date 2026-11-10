// Converts SQLite-style ? placeholders to Postgres $1..$n without touching
// question marks inside strings, identifiers, or comments.
export function convertPlaceholders(sql) {
  let out = "";
  let index = 0;
  let state = "normal";
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (state === "normal") {
      if (ch === "'") { state = "single"; out += ch; continue; }
      if (ch === '"') { state = "double"; out += ch; continue; }
      if (ch === "-" && next === "-") { state = "line"; out += ch; continue; }
      if (ch === "/" && next === "*") { state = "block"; out += ch; continue; }
      if (ch === "?") { index += 1; out += `$${index}`; continue; }
      out += ch;
      continue;
    }
    if (state === "single") {
      out += ch;
      if (ch === "'" && next === "'") { out += next; i += 1; continue; }
      if (ch === "'") state = "normal";
      continue;
    }
    if (state === "double") {
      out += ch;
      if (ch === '"') state = "normal";
      continue;
    }
    if (state === "line") {
      out += ch;
      if (ch === "\n") state = "normal";
      continue;
    }
    // block comment
    out += ch;
    if (ch === "*" && next === "/") { out += next; i += 1; state = "normal"; }
  }
  return out;
}

export function isConstraintViolation(err) {
  const code = err?.code;
  if (typeof code !== "string") return false;
  if (code.startsWith("SQLITE_CONSTRAINT")) return true;
  return /^23\d{3}$/.test(code);
}
