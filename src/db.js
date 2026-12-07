// Local SQLite helper using Tauri v2's built-in plugin bridge
const DB_PATH = "sqlite:finance.db";
let dbReady = false;

function getInvoke() {
  if (!window.__TAURI__ || !window.__TAURI__.core) {
    throw new Error("Tauri bridge not found. Make sure withGlobalTauri is true in tauri.conf.json.");
  }
  return window.__TAURI__.core.invoke;
}

async function execute(query, values = []) {
  const invoke = getInvoke();
  return invoke("plugin:sql|execute", { db: DB_PATH, query, values });
}

async function select(query, values = []) {
  const invoke = getInvoke();
  return invoke("plugin:sql|select", { db: DB_PATH, query, values });
}

// ==================== 1. INITIALIZE TABLES ====================
export async function initDB() {
  if (dbReady) return;
  const invoke = getInvoke();

  await invoke("plugin:sql|load", { db: DB_PATH });

  await execute(`
    CREATE TABLE IF NOT EXISTS expenses (
      local_id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER UNIQUE,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CNY',
      amount_in_cny REAL,
      date TEXT NOT NULL,
      category TEXT NOT NULL,
      project TEXT,
      payment_method TEXT,
      notes TEXT,
      receipt TEXT,
      is_deleted INTEGER DEFAULT 0,
      sync_status TEXT DEFAULT 'synced'
    )
  `);

  await execute(`
    CREATE TABLE IF NOT EXISTS contacts (
      local_id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER UNIQUE,
      name TEXT NOT NULL,
      sync_status TEXT DEFAULT 'synced'
    )
  `);

  await execute(`
    CREATE TABLE IF NOT EXISTS ledgers (
      local_id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER UNIQUE,
      contact_server_id INTEGER,
      contact_name TEXT NOT NULL,
      transaction_type TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      due_date TEXT,
      description TEXT,
      receipt TEXT,
      is_settled INTEGER DEFAULT 0,
      is_deleted INTEGER DEFAULT 0,
      sync_status TEXT DEFAULT 'synced'
    )
  `);

  dbReady = true;
  console.log("[SQLite] finance.db initialized and tables are ready.");
}

// The UI may still hold a temporary "local_N" id for a row that has since been
// uploaded (it got a server_id in the background). Resolve it, so deletes and
// restores of that row are sent to the server instead of only changing this computer.
async function resolveRowId(table, id) {
  if (!String(id).startsWith("local_")) return { localId: null, serverId: Number(id) };
  const localId = Number(String(id).replace("local_", ""));
  const rows = await select(`SELECT server_id FROM ${table} WHERE local_id = $1`, [localId]);
  const serverId = rows[0] && rows[0].server_id ? Number(rows[0].server_id) : null;
  return { localId, serverId };
}

// ==================== 2. EXPENSE HELPERS ====================
export async function cacheExpensesFromServer(serverExpenses) {
  for (const exp of serverExpenses) {
    await execute(
      `INSERT INTO expenses (
        server_id, amount, currency, amount_in_cny, date, category,
        project, payment_method, notes, receipt, is_deleted, sync_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'synced')
      ON CONFLICT(server_id) DO UPDATE SET
        amount = excluded.amount,
        currency = excluded.currency,
        amount_in_cny = excluded.amount_in_cny,
        date = excluded.date,
        category = excluded.category,
        project = excluded.project,
        payment_method = excluded.payment_method,
        notes = excluded.notes,
        receipt = excluded.receipt,
        is_deleted = excluded.is_deleted,
        sync_status = 'synced'
      WHERE expenses.sync_status = 'synced'`,
      [
        exp.id,
        parseFloat(exp.amount) || 0,
        exp.currency || "CNY",
        parseFloat(exp.amount_in_cny) || parseFloat(exp.amount) || 0,
        exp.date,
        exp.category,
        exp.project || "",
        exp.payment_method || "Cash",
        exp.notes || "",
        exp.receipt || "",
        exp.is_deleted ? 1 : 0,
      ]
    );
  }
}

// Removes rows that were synced before but no longer exist on the server
// (permanently deleted on the website or another device). Rows with local changes
// that haven't been pushed yet are never touched.
async function pruneMissing(table, serverRows) {
  const ids = serverRows.map((r) => Number(r.id)).filter((n) => Number.isFinite(n));
  if (ids.length === 0) {
    await execute(`DELETE FROM ${table} WHERE server_id IS NOT NULL AND sync_status = 'synced'`);
    return;
  }
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
  await execute(
    `DELETE FROM ${table}
     WHERE server_id IS NOT NULL AND sync_status = 'synced' AND server_id NOT IN (${placeholders})`,
    ids
  );
}

export async function pruneExpensesMissingOnServer(serverExpenses) {
  await pruneMissing("expenses", serverExpenses);
}

export async function pruneTrustVaultMissingOnServer(serverContacts, serverLedgers) {
  await pruneMissing("ledgers", serverLedgers);
  await pruneMissing("contacts", serverContacts);
}

export async function getLocalExpenses() {
  const rows = await select(
    `SELECT * FROM expenses WHERE is_deleted = 0 ORDER BY date DESC, local_id DESC`
  );
  return rows.map((r) => ({ ...r, id: r.server_id || `local_${r.local_id}` }));
}

export async function getDeletedExpenses() {
  const rows = await select(
    `SELECT * FROM expenses WHERE is_deleted = 1 ORDER BY date DESC, local_id DESC`
  );
  return rows.map((r) => ({ ...r, id: r.server_id || `local_${r.local_id}` }));
}

export async function addLocalExpense(exp, syncStatus = "pending_create", serverId = null) {
  const [_, lastInsertId] = await execute(
    `INSERT INTO expenses (
      server_id, amount, currency, amount_in_cny, date, category,
      project, payment_method, notes, receipt, is_deleted, sync_status
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11)`,
    [
      serverId,
      parseFloat(exp.amount) || 0,
      exp.currency || "CNY",
      parseFloat(exp.amount_in_cny) || parseFloat(exp.amount) || 0,
      exp.date,
      exp.category,
      exp.project || "",
      exp.payment_method || "Cash",
      exp.notes || "",
      exp.receipt || "",
      syncStatus,
    ]
  );
  return lastInsertId;
}

// Soft-delete -> moves to Recycle Bin (is_deleted = 1)
export async function markLocalExpenseDeleted(id) {
  const { localId, serverId } = await resolveRowId("expenses", id);
  if (serverId) {
    await execute(
      `UPDATE expenses SET is_deleted = 1, sync_status = 'pending_delete' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`UPDATE expenses SET is_deleted = 1 WHERE local_id = $1`, [localId]);
  }
}

// Restore from Recycle Bin -> back to Dashboard (is_deleted = 0)
export async function restoreLocalExpense(id) {
  const { localId, serverId } = await resolveRowId("expenses", id);
  if (serverId) {
    await execute(
      `UPDATE expenses SET is_deleted = 0, sync_status = 'pending_restore' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`UPDATE expenses SET is_deleted = 0 WHERE local_id = $1`, [localId]);
  }
}

// Permanent delete -> hides immediately (is_deleted = 2) and queues server DELETE
export async function permanentlyDeleteLocalExpense(id) {
  const { localId, serverId } = await resolveRowId("expenses", id);
  if (serverId) {
    await execute(
      `UPDATE expenses SET is_deleted = 2, sync_status = 'pending_permanent_delete' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`DELETE FROM expenses WHERE local_id = $1`, [localId]);
  }
}

export async function removeLocalExpenseRow(localId) {
  await execute(`DELETE FROM expenses WHERE local_id = $1`, [localId]);
}

export async function getPendingExpenses() {
  return select(
    `SELECT * FROM expenses WHERE sync_status != 'synced' AND NOT (sync_status = 'pending_create' AND is_deleted = 1)`
  );
}

// The server no longer has this row, but the user wants it back (restore).
// Upload it again as a brand-new record instead of losing it.
export async function requeueExpenseAsCreate(localId) {
  await execute(
    `UPDATE expenses SET server_id = NULL, is_deleted = 0, sync_status = 'pending_create' WHERE local_id = $1`,
    [localId]
  );
}

export async function markExpenseSynced(localId, serverId = null) {
  if (serverId) {
    await execute(
      `UPDATE expenses SET server_id = $1, sync_status = 'synced' WHERE local_id = $2`,
      [serverId, localId]
    );
  } else {
    await execute(`UPDATE expenses SET sync_status = 'synced' WHERE local_id = $1`, [localId]);
  }
}

// ==================== 3. TRUST VAULT HELPERS ====================
export async function cacheTrustVaultFromServer(serverContacts, serverLedgers) {
  for (const c of serverContacts) {
    await execute(
      `INSERT INTO contacts (server_id, name, sync_status)
       VALUES ($1, $2, 'synced')
       ON CONFLICT(server_id) DO UPDATE SET name = excluded.name`,
      [c.id, c.name]
    );
  }

  for (const l of serverLedgers) {
    const contactMatch = serverContacts.find((c) => c.id === l.contact);
    const contactName = l.contact_name || (contactMatch ? contactMatch.name : "Unknown Contact");

    await execute(
      `INSERT INTO ledgers (
        server_id, contact_server_id, contact_name, transaction_type,
        amount, date, due_date, description, receipt, is_settled, is_deleted, sync_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'synced')
      ON CONFLICT(server_id) DO UPDATE SET
        contact_server_id = excluded.contact_server_id,
        contact_name = excluded.contact_name,
        transaction_type = excluded.transaction_type,
        amount = excluded.amount,
        date = excluded.date,
        due_date = excluded.due_date,
        description = excluded.description,
        receipt = excluded.receipt,
        is_settled = excluded.is_settled,
        is_deleted = excluded.is_deleted,
        sync_status = 'synced'
      WHERE ledgers.sync_status = 'synced'`,
      [
        l.id,
        typeof l.contact === "object" ? l.contact.id : l.contact,
        contactName,
        l.transaction_type,
        parseFloat(l.amount) || 0,
        l.date,
        l.due_date || "",
        l.description || "",
        l.receipt || "",
        l.is_settled ? 1 : 0,
        l.is_deleted ? 1 : 0,
      ]
    );
  }
}

export async function getLocalContacts() {
  const rows = await select(`SELECT * FROM contacts ORDER BY name ASC`);
  return rows.map((r) => ({ ...r, id: r.server_id || `local_${r.local_id}` }));
}

export async function getLocalLedgers() {
  const rows = await select(
    `SELECT * FROM ledgers WHERE is_deleted = 0 AND is_settled = 0 ORDER BY date DESC, local_id DESC`
  );
  return rows.map((r) => ({
    ...r,
    id: r.server_id || `local_${r.local_id}`,
    contact: r.contact_server_id,
  }));
}

export async function getDeletedLedgers() {
  const rows = await select(
    `SELECT * FROM ledgers WHERE is_deleted = 1 ORDER BY date DESC, local_id DESC`
  );
  return rows.map((r) => ({
    ...r,
    id: r.server_id || `local_${r.local_id}`,
    contact: r.contact_server_id,
  }));
}

export async function addLocalLedger(ledger, syncStatus = "pending_create", serverId = null) {
  const [_, lastInsertId] = await execute(
    `INSERT INTO ledgers (
      server_id, contact_server_id, contact_name, transaction_type,
      amount, date, due_date, description, receipt, is_settled, is_deleted, sync_status
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, 0, $10)`,
    [
      serverId,
      ledger.contact_server_id || null,
      ledger.contact_name,
      ledger.transaction_type,
      parseFloat(ledger.amount) || 0,
      ledger.date,
      ledger.due_date || "",
      ledger.description || "",
      ledger.receipt || "",
      syncStatus,
    ]
  );
  return lastInsertId;
}

// Soft-delete -> moves Agreement to Recycle Bin (is_deleted = 1)
export async function markLocalLedgerDeleted(id) {
  const { localId, serverId } = await resolveRowId("ledgers", id);
  if (serverId) {
    await execute(
      `UPDATE ledgers SET is_deleted = 1, sync_status = 'pending_delete' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`UPDATE ledgers SET is_deleted = 1 WHERE local_id = $1`, [localId]);
  }
}

// Restore Agreement from Recycle Bin -> back to Trust Vault (is_deleted = 0)
export async function restoreLocalLedger(id) {
  const { localId, serverId } = await resolveRowId("ledgers", id);
  if (serverId) {
    await execute(
      `UPDATE ledgers SET is_deleted = 0, sync_status = 'pending_restore' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`UPDATE ledgers SET is_deleted = 0 WHERE local_id = $1`, [localId]);
  }
}

// Permanent delete -> hides immediately (is_deleted = 2) and queues server DELETE
export async function permanentlyDeleteLocalLedger(id) {
  const { localId, serverId } = await resolveRowId("ledgers", id);
  if (serverId) {
    await execute(
      `UPDATE ledgers SET is_deleted = 2, sync_status = 'pending_permanent_delete' WHERE server_id = $1`,
      [serverId]
    );
  } else {
    await execute(`DELETE FROM ledgers WHERE local_id = $1`, [localId]);
  }
}

export async function removeLocalLedgerRow(localId) {
  await execute(`DELETE FROM ledgers WHERE local_id = $1`, [localId]);
}

export async function getPendingLedgers() {
  return select(
    `SELECT * FROM ledgers WHERE sync_status != 'synced' AND NOT (sync_status = 'pending_create' AND is_deleted = 1)`
  );
}

export async function requeueLedgerAsCreate(localId) {
  await execute(
    `UPDATE ledgers SET server_id = NULL, is_deleted = 0, sync_status = 'pending_create' WHERE local_id = $1`,
    [localId]
  );
}

export async function markLedgerSynced(localId, serverId = null) {
  if (serverId) {
    await execute(
      `UPDATE ledgers SET server_id = $1, sync_status = 'synced' WHERE local_id = $2`,
      [serverId, localId]
    );
  } else {
    await execute(`UPDATE ledgers SET sync_status = 'synced' WHERE local_id = $1`, [localId]);
  }
}

export async function reassignLocalExpenseCategory(oldCategory, newCategory = "General") {
  await execute(
    `UPDATE expenses SET category = $1 WHERE LOWER(TRIM(category)) = LOWER(TRIM($2))`,
    [newCategory, oldCategory]
  );
}

export async function clearLocalDB() {
  await execute(`DELETE FROM expenses`);
  await execute(`DELETE FROM ledgers`);
  await execute(`DELETE FROM contacts`);
}