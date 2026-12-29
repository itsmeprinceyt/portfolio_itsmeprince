/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from "fs";
import path from "path";
import type { Pool, PoolConnection } from "mysql2/promise";
import { setupIndexes } from "./create.index.db";
import MIGRATIONS_TABLE_SQL from "./migration.table.db";
import { getProduction } from "../../utils/ValueFetcher/getProduction.util";

/**
 * Splits a MySQL script into individual statements, honoring `DELIMITER`
 * directives, line comments (`--`, `#`), block comments, and quoted strings.
 */
function splitSqlStatements(sql: string): string[] {
  sql = sql.replace(/\r\n/g, "\n");
  const statements: string[] = [];
  let current = "";
  let delimiter = ";";
  let i = 0;
  const len = sql.length;

  const isSpace = (c: string) => c === " " || c === "\t" || c === "\n";

  while (i < len) {
    // DELIMITER directive (client-side, must be at line start)
    if (
      (i === 0 || sql[i - 1] === "\n") &&
      /^DELIMITER\s/i.test(sql.slice(i, i + 11))
    ) {
      const eol = sql.indexOf("\n", i);
      const line = eol === -1 ? sql.slice(i) : sql.slice(i, eol);
      const m = line.match(/^DELIMITER\s+(\S+)/i);
      if (m) {
        delimiter = m[1];
        i = eol === -1 ? len : eol + 1;
        continue;
      }
    }

    // `-- ` line comment (needs whitespace/control char after `--`)
    if (
      sql[i] === "-" &&
      sql[i + 1] === "-" &&
      (i + 2 >= len || isSpace(sql[i + 2]))
    ) {
      const eol = sql.indexOf("\n", i);
      current += "\n";
      i = eol === -1 ? len : eol + 1;
      continue;
    }

    // `#` line comment
    if (sql[i] === "#") {
      const eol = sql.indexOf("\n", i);
      current += "\n";
      i = eol === -1 ? len : eol + 1;
      continue;
    }

    // `/* ... */` block comment
    if (sql[i] === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      current += " ";
      i = end === -1 ? len : end + 2;
      continue;
    }

    // String / identifier literal — copy verbatim
    const q = sql[i];
    if (q === "'" || q === '"' || q === "`") {
      current += q;
      i++;
      while (i < len) {
        if (sql[i] === "\\" && q !== "`" && i + 1 < len) {
          current += sql[i] + sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === q && sql[i + 1] === q) {
          current += q + q;
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          current += q;
          i++;
          break;
        }
        current += sql[i];
        i++;
      }
      continue;
    }

    // Delimiter match — end of current statement
    if (delimiter && sql.startsWith(delimiter, i)) {
      const stmt = current.trim();
      if (stmt) statements.push(stmt);
      current = "";
      i += delimiter.length;
      continue;
    }

    current += sql[i];
    i++;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Limits a migration filename to the 255 characters of the `filename`
 * column. The timestamp prefix (digits plus `_`) and the last extension
 * (`.sql`) always survive; only the middle part is cut, from its start.
 * Example: `20261210171951458_` (18) + `.sql` (4) leaves 233 characters
 * for the middle part.
 */
function limitMigrationFilename(file: string): string {
  const limit = 255;
  if (file.length <= limit) return file;
  const ext = path.extname(file);
  const stem = ext ? file.slice(0, -ext.length) : file;
  const prefixMatch = stem.match(/^\d+_/);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const middleBudget = limit - prefix.length - ext.length;
  if (middleBudget <= 0) return stem.slice(0, limit - ext.length) + ext;
  const middle = stem.slice(prefix.length, prefix.length + middleBudget);
  return prefix + middle + ext;
}

/**
 * Executes all SQL statements contained in a MySQL script using the provided connection.
 *
 * @async
 * @function runSqlFile
 * @param {PoolConnection} conn - Active MySQL connection used to execute the statements
 * @param {string} sql - MySQL script containing one or more SQL statements
 *
 * @description
 * Splits the provided SQL script into individual statements and executes them
 * one at a time on the supplied database connection. The pool runs with
 * `multipleStatements: false` (an injection amplifier must never be on for the
 * pool that serves requests), so each statement is sent on its own.
 */
async function runSqlFile(conn: PoolConnection, sql: string) {
  const statements = splitSqlStatements(sql);
  for (const stmt of statements) {
    await conn.query(stmt);
  }
}

/**
 * Discovers and executes pending database migrations from the migrations directory.
 *
 * @async
 * @function runMigrations
 * @param {Pool} pool - MySQL connection pool used to acquire a database connection
 *
 * @description
 * Workflow:
 *   1. Resolve the database migrations directory
 *   2. Create the migrations directory if it does not exist
 *   3. Acquire a database connection from the pool
 *   4. Initialize the migrations tracking table
 *   5. Retrieve previously applied migration filenames
 *   6. Read and sort all `.sql` migration files
 *   7. Skip migrations that have already been applied
 *   8. Read and execute each pending migration file
 *   9. Record each successfully applied migration (timestamp auto-set by DB)
 *   10. Log migration processing status
 *   11. Determine the current production environment
 *   12. Setup database indexes based on the environment
 *   13. Release the database connection
 */
export async function runMigrations(pool: Pool) {
  console.log("[MIGRATION - CHECKING] Scanning for pending migrations");

  const migrationsDir = path.join(
    process.cwd(),
    "src",
    "lib",
    "Database",
    "Migrations",
  );

  if (!fs.existsSync(migrationsDir)) {
    console.warn(
      `[MIGRATION - CREATE] ➤ Directory not found : ${migrationsDir} — creating it`,
    );
    fs.mkdirSync(migrationsDir, { recursive: true });
  }

  const conn: PoolConnection = await pool.getConnection();

  try {
    await conn.query(MIGRATIONS_TABLE_SQL);

    const [rows] = await conn.query("SELECT filename FROM migrations");
    const applied = new Set((rows as any[]).map((r) => r.filename));

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.toLowerCase().endsWith(".sql"))
      .sort();

    // `filename` is VARCHAR(255). A longer file is renamed on disk before
    // it is applied, so the stored name matches the column. If the renamed
    // file is already applied, it is skipped and the duplicate removed from
    // disk. Two different long files must not be renamed to the same name:
    // that check keeps the first one and warns about the rest.
    const seenNames = new Map<string, string>();
    const runnableFiles: string[] = [];
    for (const file of files) {
      const limited = limitMigrationFilename(file);
      if (limited !== file) {
        const targetPath = path.join(migrationsDir, limited);
        if (applied.has(limited) || seenNames.has(limited)) {
          console.warn(
            `[MIGRATION - LIMIT] ➤ ${file} is over 255 characters and its limited name ${limited} is already applied or seen — removing the duplicate from disk`,
          );
          fs.unlinkSync(path.join(migrationsDir, file));
          continue;
        }
        if (fs.existsSync(targetPath)) {
          console.warn(
            `[MIGRATION - LIMIT] ➤ ${file} is over 255 characters but ${limited} already exists on disk — leaving the file alone and skipping it`,
          );
          continue;
        }
        fs.renameSync(path.join(migrationsDir, file), targetPath);
        console.warn(
          `[MIGRATION - LIMIT] ➤ ${file} is over 255 characters — renamed to ${limited}`,
        );
      }
      if (seenNames.has(limited)) {
        console.warn(
          `[MIGRATION - LIMIT] ➤ ${limited} appears more than once after limiting — skipping the later file`,
        );
        continue;
      }
      seenNames.set(limited, file);
      runnableFiles.push(limited);
    }

    let appliedCount = 0;
    let skippedCount = 0;

    for (const file of runnableFiles) {
      if (applied.has(file)) {
        skippedCount++;
        console.log(`[MIGRATION - SKIP] ➤ ${file} already applied`);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await runSqlFile(conn, sql);
      await conn.query("INSERT INTO migrations (filename) VALUES (?)", [file]);
      appliedCount++;
      console.log(`[MIGRATION - APPLIED] >_ ${file}`);
    }

    if (appliedCount === 0 && skippedCount > 0) {
      console.log("[MIGRATION - SKIP] ➤ All migrations already applied");
    } else if (appliedCount === 0 && skippedCount === 0) {
      console.log("[MIGRATION - SKIP] ➤ No migration files found");
    } else {
      console.log(
        `[MIGRATION - READY] >_ Migrations processed (applied: ${appliedCount}, skipped: ${skippedCount})`,
      );
    }

    const isProduction: boolean = getProduction();
    await setupIndexes(pool, isProduction);
  } finally {
    conn.release();
  }
}
