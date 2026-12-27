"""Durable, atomic job->owner store for the isolated bridge (SQLite, WAL).

Ownership survives a process restart and is safe under concurrent writers. Each statement
is autocommitted; the upsert is a single atomic statement. A fresh connection per call keeps
it thread-safe for the ThreadingHTTPServer. Isolated test artifact — no production state."""
import sqlite3
import time


class JobStore:
    def __init__(self, path):
        self.path = str(path)
        with self._conn() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.execute(
                "CREATE TABLE IF NOT EXISTS job_owners("
                "job_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, "
                "owner_id TEXT NOT NULL, created_at REAL NOT NULL)"
            )

    def _conn(self):
        c = sqlite3.connect(self.path, timeout=10, isolation_level=None)  # autocommit
        c.execute("PRAGMA busy_timeout=10000")
        return c

    def put(self, job_id, tenant_id, owner_id):
        with self._conn() as c:
            c.execute(
                "INSERT INTO job_owners(job_id,tenant_id,owner_id,created_at) VALUES(?,?,?,?) "
                "ON CONFLICT(job_id) DO UPDATE SET tenant_id=excluded.tenant_id, owner_id=excluded.owner_id",
                (job_id, tenant_id, owner_id, time.time()),
            )

    def get(self, job_id):
        with self._conn() as c:
            r = c.execute(
                "SELECT tenant_id,owner_id FROM job_owners WHERE job_id=?", (job_id,)
            ).fetchone()
            return (r[0], r[1]) if r else None

    def count(self):
        with self._conn() as c:
            return c.execute("SELECT COUNT(*) FROM job_owners").fetchone()[0]
