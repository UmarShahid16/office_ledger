import initSqlJs from 'sql.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const filePath = fileURLToPath(new URL('./office-ledger.sqlite', import.meta.url));
const SQL = await initSqlJs({ locateFile: () => fileURLToPath(new URL('../node_modules/sql.js/dist/sql-wasm.wasm', import.meta.url)) });
const db = new SQL.Database(existsSync(filePath) ? readFileSync(filePath) : undefined);
db.run('PRAGMA foreign_keys = ON');
db.run(`
  CREATE TABLE IF NOT EXISTS employees (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT DEFAULT 'Team member', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS bills (id INTEGER PRIMARY KEY AUTOINCREMENT, bill_date TEXT NOT NULL, hotel_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS bill_participants (bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE, employee_id INTEGER NOT NULL REFERENCES employees(id), PRIMARY KEY (bill_id, employee_id));
  CREATE TABLE IF NOT EXISTS bill_items (id INTEGER PRIMARY KEY AUTOINCREMENT, bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE, name TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0), split_type TEXT NOT NULL CHECK (split_type IN ('EVERYONE', 'CONSUMERS_ONLY')));
  CREATE TABLE IF NOT EXISTS item_consumers (item_id INTEGER NOT NULL REFERENCES bill_items(id) ON DELETE CASCADE, employee_id INTEGER NOT NULL REFERENCES employees(id), PRIMARY KEY (item_id, employee_id));
`);

const save = () => writeFileSync(filePath, Buffer.from(db.export()));
const wrapper = {
  exec: (sql) => { db.run(sql); save(); },
  prepare: (sql) => ({
    all: (...params) => { const statement = db.prepare(sql); statement.bind(params); const rows = []; while (statement.step()) rows.push(statement.getAsObject()); statement.free(); return rows; },
    get: (...params) => { const statement = db.prepare(sql); statement.bind(params); const row = statement.step() ? statement.getAsObject() : undefined; statement.free(); return row; },
    run: (...params) => {
      const statement = db.prepare(sql);
      statement.bind(params);
      statement.step();
      statement.free();
      const idStatement = db.prepare('SELECT last_insert_rowid() AS id');
      const id = idStatement.step() ? idStatement.getAsObject().id : undefined;
      idStatement.free();
      save();
      return { lastInsertRowid: id };
    }
  }),
  transaction: (fn) => (...args) => fn(...args)
};
export default wrapper;
