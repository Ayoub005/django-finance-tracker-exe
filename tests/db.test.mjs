// Tests for src/db.js (the offline database and sync rules), run against a real
// in-memory SQLite database. Run with:  npm test   (needs Node 22.5+ for node:sqlite)
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
globalThis.window = { __TAURI__: { core: { invoke: async (cmd, { query, values }) => {
  if (cmd.endsWith("|load")) return;
  const st = db.prepare(query.replace(/\$(\d+)/g, "?$1"));
  const args = (values || []).map((x) => (x === undefined ? null : typeof x === "boolean" ? Number(x) : x));
  if (cmd.endsWith("|select")) return st.all(...args);
  const r = st.run(...args);
  return [r.changes, Number(r.lastInsertRowid)];
}}}};
const m = await import(new URL("../src/db.js", import.meta.url).href);
let failed = 0;
const ok = (c, msg) => { console.log(`${c ? "ok  " : "FAIL"} - ${msg}`); if (!c) failed++; };
await m.initDB();

// ---- Caching, pruning and keeping unsynced changes ----
const srv = [
  { id: 1, amount: "10", currency: "CNY", amount_in_cny: "10", date: "2026-12-01", category: "Food", is_deleted: false },
  { id: 2, amount: "5", currency: "USD", amount_in_cny: "36", date: "2026-12-02", category: "Taxi", is_deleted: false },
  { id: 3, amount: "7", currency: "CNY", amount_in_cny: "7", date: "2026-12-03", category: "Books", is_deleted: true },
];
await m.cacheExpensesFromServer(srv); await m.pruneExpensesMissingOnServer(srv);
ok((await m.getLocalExpenses()).length === 2, "active rows cached");
ok((await m.getDeletedExpenses()).length === 1, "web recycle-bin row shows in desktop recycle bin");

// offline-created row must survive pruning
await m.addLocalExpense({ amount: 3, date: "2026-12-04", category: "Snack" }, "pending_create");
// user deletes #2 locally (pending) while #1 gets permanently deleted on the website
await m.markLocalExpenseDeleted(2);
const srv2 = srv.filter(e => e.id !== 1);
await m.cacheExpensesFromServer(srv2); await m.pruneExpensesMissingOnServer(srv2);
const active = await m.getLocalExpenses();
ok(!active.some(e => e.server_id === 1), "row permanently deleted on website is removed locally");
ok(active.some(e => String(e.id).startsWith("local_")), "unsynced offline row is kept");
const pend = await m.getPendingExpenses();
ok(pend.some(e => e.server_id === 2 && e.sync_status === "pending_delete"), "pending local delete not overwritten by server data");

// restore of a row that no longer exists on server -> re-queued as create
const row3 = (await m.getDeletedExpenses()).find(e => e.server_id === 3);
await m.restoreLocalExpense(3);
await m.requeueExpenseAsCreate(row3.local_id);
const p3 = (await m.getPendingExpenses()).find(e => e.local_id === row3.local_id);
ok(p3 && p3.sync_status === "pending_create" && p3.server_id === null && p3.is_deleted === 0, "restore after server 404 is re-uploaded");

// ledgers + contacts
const contacts = [{ id: 10, name: "Adam" }, { id: 11, name: "Saad" }];
const ledgers = [{ id: 20, contact: 10, contact_name: "Adam", transaction_type: "LENT", amount: "50", date: "2026-12-01", is_settled: false, is_deleted: false }];
await m.cacheTrustVaultFromServer(contacts, ledgers); await m.pruneTrustVaultMissingOnServer(contacts, ledgers);
ok((await m.getLocalLedgers()).length === 1 && (await m.getLocalContacts()).length === 2, "vault cached");
await m.cacheTrustVaultFromServer([contacts[0]], []); await m.pruneTrustVaultMissingOnServer([contacts[0]], []);
ok((await m.getLocalLedgers()).length === 0 && (await m.getLocalContacts()).length === 1, "vault rows deleted on server are removed");

await m.clearLocalDB();

// ---- Rows created offline, uploaded, then deleted with their temporary id ----
// 1. Created offline / via Ctrl+K -> UI holds "local_1"
const localId = await m.addLocalExpense({ amount: 45, date: "2026-12-07", category: "Food & Dining" }, "pending_create");
// 2. Background sync uploads it and it gets server id 77
await m.markExpenseSynced(localId, 77);
// 3. User deletes it using the stale "local_1" id
await m.markLocalExpenseDeleted(`local_${localId}`);
const pending = await m.getPendingExpenses();
ok(pending.length === 1 && pending[0].sync_status === "pending_delete" && pending[0].server_id === 77, "delete of an uploaded row (stale local id) is queued for the server");
// 4. A pull from the server must not bring it back
await m.cacheExpensesFromServer([{ id: 77, amount: "45", currency: "CNY", amount_in_cny: "45", date: "2026-12-07", category: "Food & Dining", is_deleted: false }]);
ok((await m.getLocalExpenses()).length === 0, "deleted row does not reappear after a pull");
// 5. Restore with the stale id is sent too
await m.markExpenseSynced(localId);
await m.restoreLocalExpense(`local_${localId}`);
ok((await m.getPendingExpenses())[0]?.sync_status === "pending_restore", "restore of an uploaded row (stale local id) is queued");
// 6. A row that never reached the server is still handled locally only
const l2 = await m.addLocalExpense({ amount: 9, date: "2026-12-07", category: "General" }, "pending_create");
await m.permanentlyDeleteLocalExpense(`local_${l2}`);
ok(!(await m.getPendingExpenses()).some(e => e.local_id === l2), "never-uploaded row is removed locally without a server call");
// Ledgers
const lid = await m.addLocalLedger({ contact_name: "Omar", transaction_type: "LENT", amount: 85, date: "2026-12-07" }, "pending_create");
await m.markLedgerSynced(lid, 501);
await m.markLocalLedgerDeleted(`local_${lid}`);
ok((await m.getPendingLedgers())[0]?.sync_status === "pending_delete", "same fix for Trust Vault agreements");

if (failed) { console.error(`\n${failed} test(s) failed`); process.exit(1); }
console.log("\nAll database tests passed.");
