"""Durable job-ownership + media-safety tests. Run: python gateway/store_test.py
Covers: ownership persists across restart, concurrent writers, owner-mismatch detection,
path traversal rejection, byte-range math (206/416/suffix). JWT expiry is verified at the
gateway layer (minu-yt-gateway.jwt.test.mjs, 7/7)."""
import os
import sys
import tempfile
import threading

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "gateway"))
from job_store import JobStore
from media_util import safe_media_path, parse_range

results = []
def ok(name, cond): results.append((name, bool(cond)))


def main():
    d = tempfile.mkdtemp(prefix="jobstore_test_")
    db = os.path.join(d, "jobs.sqlite")

    s = JobStore(db)
    s.put("job-1", "tenant-demo", "owner-example-demo")
    s.put("job-2", "tenant-demo", "owner-bob")
    ok("put/get roundtrip", s.get("job-1") == ("tenant-demo", "owner-example-demo"))
    ok("owner mismatch is detectable (job-2 != caller A)", s.get("job-2") != ("tenant-demo", "owner-example-demo"))
    ok("unknown job -> None (404 path)", s.get("nope") is None)

    # durability: a NEW store object on the same file (simulates process restart) still has it
    del s
    s2 = JobStore(db)
    ok("ownership survives restart (job-1)", s2.get("job-1") == ("tenant-demo", "owner-example-demo"))
    ok("ownership survives restart (job-2)", s2.get("job-2") == ("tenant-demo", "owner-bob"))

    # concurrency: many threads write distinct jobs at once; WAL + busy_timeout must not error
    errors = []
    def worker(i):
        try:
            s2.put(f"c-{i}", "tenant-demo", f"owner-{i % 3}")
            assert s2.get(f"c-{i}") == ("tenant-demo", f"owner-{i % 3}")
        except Exception as e:  # noqa: BLE001
            errors.append(repr(e))
    ts = [threading.Thread(target=worker, args=(i,)) for i in range(50)]
    for t in ts: t.start()
    for t in ts: t.join()
    ok("50 concurrent writers, no errors", not errors)
    ok("all concurrent jobs persisted", all(s2.get(f"c-{i}") == ("tenant-demo", f"owner-{i % 3}") for i in range(50)))
    ok("concurrent upsert is atomic (count == 2 + 50)", s2.count() == 52)

    # media safety: traversal + owner scoping
    out = os.path.join(d, "out")
    os.makedirs(os.path.join(out, "tenant-demo", "owner-example-demo"), exist_ok=True)
    good = safe_media_path(out, "tenant-demo", "owner-example-demo", "x.mp4")
    ok("valid media path resolves under owner dir", good is not None and good.name == "x.mp4")
    ok("traversal '../' rejected", safe_media_path(out, "tenant-demo", "owner-example-demo", "../../etc/passwd") is None)
    ok("slash in name rejected", safe_media_path(out, "tenant-demo", "owner-example-demo", "a/b.mp4") is None)
    ok("traversal via tenant rejected", safe_media_path(out, "..", "owner", "x.mp4") is None)
    ok("empty owner rejected", safe_media_path(out, "tenant-demo", "", "x.mp4") is None)

    # range math
    ok("no range -> full", parse_range(None, 1000) == ("full", None))
    ok("bytes=0-99 -> (0,99)", parse_range("bytes=0-99", 1000) == ("ok", (0, 99)))
    ok("suffix bytes=-100 -> last 100", parse_range("bytes=-100", 1000) == ("ok", (900, 999)))
    ok("open end bytes=500- -> (500,999)", parse_range("bytes=500-", 1000) == ("ok", (500, 999)))
    ok("past-eof bytes=99999- -> unsat (416)", parse_range("bytes=99999-", 1000) == ("unsat", None))
    ok("garbage range -> unsat (416)", parse_range("bytes=abc", 1000) == ("unsat", None))

    passed = sum(1 for _, g in results if g)
    print("\nDURABLE STORE + MEDIA SAFETY TESTS")
    for n, g in results:
        print(f"  {'ok  ' if g else 'FAIL'}: {n}")
    print(f"\n{passed}/{len(results)} passed")
    print(f"STORE_TESTS: {'PASS' if passed == len(results) else 'FAIL'}")
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
