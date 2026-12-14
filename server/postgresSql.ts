/** Convert the small SQLite-compatible SQL subset used by the legacy DB layer to PostgreSQL. */
export function translateSql(input: string): string {
  let sql = input.trim().replace(/;\s*$/, '');
  const ignoreConflicts = /^INSERT\s+OR\s+IGNORE\s+INTO\s+/i.test(sql);
  if (ignoreConflicts) sql = sql.replace(/^INSERT\s+OR\s+IGNORE\s+INTO\s+/i, 'INSERT INTO ');

  let output = '';
  let parameterIndex = 0;
  let quote: "'" | '"' | '`' | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    if (quote) {
      output += char;
      if (char === quote) {
        if (sql[i + 1] === quote) {
          output += sql[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      } else if (char === '\\' && sql[i + 1] && quote === "'") {
        output += sql[i + 1];
        i += 1;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      output += char === '`' ? '"' : char;
      continue;
    }
    if (char === '?') {
      parameterIndex += 1;
      output += `$${parameterIndex}`;
      continue;
    }
    output += char;
  }

  if (ignoreConflicts && !/\bON\s+CONFLICT\b/i.test(output)) {
    output += ' ON CONFLICT DO NOTHING';
  }
  return output;
}
