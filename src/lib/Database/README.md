# Steps

1. Open `https://prince-timestamp-generator.vercel.app/` and copy the timestamp

- If for some reason you cannot open the website well, here is how the timestamp is created:

```
 useEffect(() => {
    const tick = () => {
      const now = new Date();
      const datePart = now
        .toISOString()
        .replace(/[-:T.Z]/g, "")
        .slice(0, 14);
      const milliseconds = String(now.getMilliseconds())
        .padStart(3, "0")
        .slice(0, 4);
      setTimestamp(datePart + milliseconds);
    };

    tick();
    const interval = setInterval(tick, 47);

    return () => clearInterval(interval);
  }, []);
```

- So mimic the output and then use the timestamp you'd get from this output

2. Make a folder inside `./Migrations/{timestamps}_file_name.sql`
3. Restart the server.

> The migration file would be applied automatically.

# Date and time storage

- DATETIME columns store UTC as plain text, for example `2026-12-17 15:44:10`.
  There is no `T`, `Z` or offset in the stored value.
- Writes use `getCurrentDateTime()` / `formatSqlDateTime()`
  (`src/utils/ValueFetcher/getDateTime.util.ts`).
- The pool in `connection.db.ts` sets `timezone: "Z"`, so the driver reads and
  writes DATETIME values as UTC. Do not remove it: a local driver timezone
  shifts every timestamp returned by the API.
- `formatDateTime()` (`src/utils/Formator/formatDateTime.util.ts`) treats a
  plain `YYYY-MM-DD HH:MM:SS` string as UTC, then renders it in the browser's
  local time. Client code must use this helper instead of reading date parts.
- A route that reads a timestamp as plain text with `DATE_FORMAT` receives the
  same UTC text. The PDF invoice reads it as UTC and prints IST.
