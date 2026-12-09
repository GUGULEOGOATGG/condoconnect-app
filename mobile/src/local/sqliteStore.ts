import * as SQLite from 'expo-sqlite';
import { TABLES } from './seed';
import type { LocalState } from './seed';
import type { LocalStore } from './server';

/**
 * Banco SQLite no próprio aparelho (arquivo condoconnect.db). Cada tabela do CondoConnect
 * (users, tickets, chats, mensagens...) é uma tabela SQLite com uma linha por registro.
 */
export function sqliteStore(name = 'condoconnect.db'): LocalStore {
  let opening: Promise<SQLite.SQLiteDatabase> | null = null;
  const open = () => (opening ??= (async () => {
    const db = await SQLite.openDatabaseAsync(name);
    await db.execAsync([
      'PRAGMA journal_mode = WAL;',
      'CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY NOT NULL, valor TEXT NOT NULL);',
      ...TABLES.map(table => `CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY NOT NULL, dados TEXT NOT NULL);`),
    ].join('\n'));
    return db;
  })());

  return {
    async load() {
      const db = await open();
      const meta = await db.getFirstAsync<{ valor: string }>('SELECT valor FROM meta WHERE chave = ?', 'estado');
      if (!meta) return null;
      const header = JSON.parse(meta.valor) as Pick<LocalState, 'version' | 'seq'>;
      const state = { ...header } as LocalState;
      for (const table of TABLES) {
        const rows = await db.getAllAsync<{ dados: string }>(`SELECT dados FROM ${table} ORDER BY id`);
        (state as Record<string, unknown>)[table] = rows.map(row => JSON.parse(row.dados));
      }
      return state;
    },
    async save(state) {
      const db = await open();
      await db.withTransactionAsync(async () => {
        for (const table of TABLES) {
          await db.runAsync(`DELETE FROM ${table}`);
          const insert = await db.prepareAsync(`INSERT INTO ${table} (id, dados) VALUES (?, ?)`);
          try {
            for (const row of state[table] as { id: number }[]) await insert.executeAsync(row.id, JSON.stringify(row));
          } finally { await insert.finalizeAsync(); }
        }
        await db.runAsync('INSERT OR REPLACE INTO meta (chave, valor) VALUES (?, ?)', 'estado', JSON.stringify({ version: state.version, seq: state.seq }));
      });
    },
    async clear() {
      const db = await open();
      await db.withTransactionAsync(async () => {
        for (const table of TABLES) await db.runAsync(`DELETE FROM ${table}`);
        await db.runAsync('DELETE FROM meta');
      });
    },
  };
}
