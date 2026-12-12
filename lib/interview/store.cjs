const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');

class RequestError extends Error {
  constructor(status, message, latest) {
    super(message);
    this.status = status;
    this.latest = latest;
  }
}

const schema = [
  {
    cases: {
      company: "TEXT NOT NULL", role: "TEXT NOT NULL", jd: "TEXT NOT NULL DEFAULT ''",
      tags: "TEXT NOT NULL DEFAULT ''", resumeNotes: "TEXT NOT NULL DEFAULT ''",
      resumeRef: "TEXT", projectIds: "TEXT NOT NULL DEFAULT '[]'", importedMarkdown: "TEXT NOT NULL DEFAULT ''"
    },
    rounds: {
      caseId: "TEXT NOT NULL REFERENCES cases(id)", name: "TEXT NOT NULL", date: "TEXT NOT NULL",
      preparation: "TEXT NOT NULL DEFAULT ''", notes: "TEXT NOT NULL DEFAULT ''",
      sentResume: "TEXT"
    },
    assets: {
      caseId: "TEXT NOT NULL REFERENCES cases(id)", roundId: "TEXT REFERENCES rounds(id)",
      kind: "TEXT NOT NULL", name: "TEXT NOT NULL", filename: "TEXT NOT NULL UNIQUE",
      mime: "TEXT NOT NULL", size: "INTEGER NOT NULL", sha256: "TEXT NOT NULL"
    },
    reflection_items: {
      roundId: "TEXT NOT NULL REFERENCES rounds(id)", question: "TEXT NOT NULL DEFAULT ''",
      answer: "TEXT NOT NULL DEFAULT ''", feedback: "TEXT NOT NULL DEFAULT ''",
      observation: "TEXT NOT NULL DEFAULT ''", goal: "TEXT NOT NULL DEFAULT ''",
      practiceDate: "TEXT NOT NULL DEFAULT ''", practiceResult: "TEXT NOT NULL DEFAULT ''",
      assetId: "TEXT REFERENCES assets(id)", startMs: "INTEGER", endMs: "INTEGER"
    },
    jobs: {
      caseId: "TEXT NOT NULL REFERENCES cases(id)", roundId: "TEXT REFERENCES rounds(id)",
      kind: "TEXT NOT NULL", key: "TEXT NOT NULL UNIQUE", status: "TEXT NOT NULL",
      options: "TEXT NOT NULL", result: "TEXT", error: "TEXT", attempts: "INTEGER NOT NULL DEFAULT 0"
    },
    transcripts: {
      roundId: "TEXT NOT NULL REFERENCES rounds(id)", assetId: "TEXT REFERENCES assets(id)",
      jobId: "TEXT UNIQUE REFERENCES jobs(id)", segments: "TEXT NOT NULL DEFAULT '[]'",
      text: "TEXT NOT NULL DEFAULT ''"
    }
  },
  { cases: {
    roleResearch: "TEXT NOT NULL DEFAULT ''", commonQuestions: "TEXT NOT NULL DEFAULT ''", preparedResume: "TEXT"
  } }
];
const definitions = { ...schema[0], cases: { ...schema[0].cases, ...schema[1].cases } };
const jsonColumns = new Set(['resumeRef', 'projectIds', 'preparedResume', 'sentResume', 'options', 'result', 'segments']);
const now = () => new Date().toISOString();

function decode(row) {
  if (!row) return null;
  const data = { ...row };
  for (const key of jsonColumns) {
    if (typeof data[key] === 'string') data[key] = JSON.parse(data[key]);
  }
  return data;
}

function bindings(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [
    key, jsonColumns.has(key) && value !== null ? JSON.stringify(value) : value
  ]));
}

function openStore(filename) {
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true });
  db.exec('PRAGMA busy_timeout = 3000');
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction(() => {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version > schema.length) throw new Error('SQLite 数据库来自较新的版本');
      db.exec('CREATE TABLE IF NOT EXISTS service_lock (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER NOT NULL) STRICT');
      if (version === 0) {
        for (const [table, columns] of Object.entries(schema[0])) {
          db.exec('CREATE TABLE ' + table + ' (id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL DEFAULT 1, '
            + 'createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, '
            + Object.entries(columns).map(([name, type]) => name + ' ' + type).join(', ') + ') STRICT');
        }
        db.exec('CREATE INDEX round_case ON rounds(caseId); CREATE INDEX asset_case ON assets(caseId); '
          + 'CREATE INDEX reflection_round ON reflection_items(roundId); CREATE INDEX transcript_round ON transcripts(roundId); '
          + 'CREATE INDEX jobs_status ON jobs(status, createdAt); PRAGMA user_version = 1');
      }
      if (version < 2) {
        for (const [name, type] of Object.entries(schema[1].cases)) db.exec('ALTER TABLE cases ADD COLUMN ' + name + ' ' + type);
        db.exec('PRAGMA user_version = 2');
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const one = (sql, ...params) => decode(db.prepare(sql).get(...params));
  const all = (sql, ...params) => db.prepare(sql).all(...params).map(decode);
  function get(table, id) {
    if (!Object.hasOwn(definitions, table)) throw new Error('Unknown table');
    return one('SELECT * FROM ' + table + ' WHERE id = ?', id);
  }
  function requireRow(table, id) {
    const row = get(table, id);
    if (!row) throw new RequestError(404, '记录不存在');
    return row;
  }
  function writable(table, values) {
    if (!Object.hasOwn(definitions, table) || Object.keys(values).some(key => !Object.hasOwn(definitions[table], key))) {
      throw new Error('Invalid store fields');
    }
  }
  function create(table, fields, id = randomUUID()) {
    writable(table, fields);
    const values = { ...fields, id, createdAt: now(), updatedAt: now() };
    const keys = Object.keys(values);
    db.prepare('INSERT INTO ' + table + ' (' + keys.join(', ') + ') VALUES ('
      + keys.map(key => '$' + key).join(', ') + ')').run(bindings(values));
    return get(table, id);
  }
  function edit(table, id, revision, fields) {
    writable(table, fields);
    const latest = requireRow(table, id);
    if (latest.revision !== revision) throw new RequestError(409, '记录已更新，请对照当前版本', latest);
    if (!Object.keys(fields).length) return latest;
    const values = { ...fields, id, revision, updatedAt: now() };
    const sets = Object.keys(fields).map(key => key + ' = $' + key).join(', ');
    const result = db.prepare('UPDATE ' + table + ' SET ' + sets + ', revision = revision + 1, updatedAt = $updatedAt'
      + ' WHERE id = $id AND revision = $revision').run(bindings(values));
    if (!result.changes) throw new RequestError(409, '记录已更新，请对照当前版本', get(table, id));
    return get(table, id);
  }

  function claimService() {
    transaction(() => {
      const existing = one('SELECT pid FROM service_lock WHERE id = 1');
      if (existing) {
        try { process.kill(existing.pid, 0); }
        catch (error) { if (error.code === 'ESRCH') db.exec('DELETE FROM service_lock WHERE id = 1'); else throw error; }
        if (one('SELECT pid FROM service_lock WHERE id = 1')) throw new Error('此数据目录已有面试服务在运行');
      }
      db.prepare('INSERT INTO service_lock (id, pid) VALUES (1, ?)').run(process.pid);
    });
  }
  function close(release = false) {
    if (release) db.prepare('DELETE FROM service_lock WHERE id = 1 AND pid = ?').run(process.pid);
    db.close();
  }
  return { one, all, get, requireRow, create, edit, transaction, claimService, close };
}

module.exports = { openStore, RequestError };
