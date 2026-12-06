// SPDX-License-Identifier: MIT
import { DatabaseSync } from "node:sqlite";
import { serialize, deserialize } from "node:v8";
import { emptyDailyLedger } from "../../lqc-creator-space-03/app/daily-accounting.mjs";

export function openLedger(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, state BLOB NOT NULL
    )`);
  db.prepare("INSERT OR IGNORE INTO ledger VALUES (1,0,?)").run(serialize({
    accounting: emptyDailyLedger(), cursor: new Map(), payments: new Map(),
  }));
  const read = db.prepare("SELECT revision,state FROM ledger WHERE id=1");
  const write = db.prepare("UPDATE ledger SET revision=revision+1,state=? WHERE id=1 AND revision=?");
  return {
    load() {
      const { revision, state } = read.get();
      return { revision, state: deserialize(state) };
    },
    commit(revision, state) {
      return write.run(serialize(state), revision).changes === 1;
    },
    close: () => db.close(),
  };
}
