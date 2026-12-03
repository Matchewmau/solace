import { convertPlaceholders } from "./sql.mjs";

function normalizeResult(result) {
  const rows = result?.rows ?? [];
  return {
    rows,
    changes: result?.rowCount ?? result?.affectedRows ?? 0,
    lastInsertRowid: rows[0]?.id ?? null,
  };
}

export function createQueryApi(executor) {
  async function all(sql, params = []) {
    return normalizeResult(await executor(convertPlaceholders(sql), params)).rows;
  }
  async function get(sql, params = []) {
    return (await all(sql, params))[0];
  }
  async function run(sql, params = []) {
    const result = normalizeResult(await executor(convertPlaceholders(sql), params));
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  }
  async function exec(sql) {
    return executor(sql, []);
  }
  return { all, get, run, exec };
}

export function createPoolAdapter(pool) {
  const api = createQueryApi((text, params) => pool.query(text, params));
  return {
    ...api,
    async tx(callback) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const tx = createQueryApi((text, params) => client.query(text, params));
        const result = await callback(tx);
        await client.query("commit");
        return result;
      } catch (err) {
        await client.query("rollback");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

export function createSingleConnectionAdapter(connection, { lock } = {}) {
  let tail = Promise.resolve();
  const acquire = lock ?? ((fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  });
  const raw = (text, params) => connection.query(text, params);
  const rawExec = (sql) =>
    connection.exec ? connection.exec(sql) : raw(sql, []);
  // Multi-statement SQL needs the simple-query path (PGlite exec) inside a
  // transaction too, not just at the top level.
  const txApi = { ...createQueryApi(raw), exec: rawExec };
  // PGlite has one connection. Serialize every public query, not just
  // transactions, so a query cannot interleave with an open transaction.
  const api = createQueryApi((text, params) =>
    acquire(() => raw(text, params)),
  );
  return {
    ...api,
    exec(sql) {
      return acquire(() => rawExec(sql));
    },
    tx(callback) {
      return acquire(async () => {
        try {
          await raw("begin");
          const result = await callback(txApi);
          await raw("commit");
          return result;
        } catch (err) {
          await raw("rollback");
          throw err;
        }
      });
    },
    close: () => connection.close(),
  };
}
