#!/usr/bin/env python3
"""Run rolled-back amount lifecycle cases on the isolated finance develop project."""
import concurrent.futures
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

PROJECT = "vaaykmqshkuunewjrxuy"
SOURCE = Path(__file__).resolve().parent
REPO = SOURCE.parents[2]
FUNCTIONS = ("_shared", "ledger-daily", "ledger-payment", "ledger-reversal")
PREFIX = "qa-amount-lifecycle-"


def main(report_path):
    token = os.environ["SUPABASE_ACCESS_TOKEN"]
    secret = secrets.token_urlsafe(32)
    slug = PREFIX + secrets.token_hex(5)

    def hosted_json(url, *, headers, data=None):
        with urlopen(Request(url, headers=headers, data=data), timeout=95) as response:
            return json.load(response)

    def query(sql):
        return hosted_json(f"https://api.supabase.com/v1/projects/{PROJECT}/database/query",
                           headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                           data=json.dumps({"query": "set transaction read only; " + sql}).encode())

    def fetch(offset):
        url = f"https://{PROJECT}.supabase.co/functions/v1/{slug}?{urlencode({'offset': offset})}"
        for attempt in range(3):
            try:
                payload = hosted_json(url, headers={"x-qa-token": secret, "x-region": "us-west-2"})
                break
            except HTTPError as error:
                detail = error.read().decode(errors="replace")[:250]
                if error.code not in (502, 503, 546) or attempt == 2:
                    raise RuntimeError(f"Hosted QA offset {offset}: HTTP {error.code} {detail}") from error
                time.sleep(1 + attempt)
        for case in payload["results"]:
            if not case["pass"]:
                print("FAIL", case["id"], case["error"], flush=True)
        return payload

    def run_batched():
        first = fetch(0)
        count, batch_size = first["count"], first["batchSize"]
        results = first["results"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            for page in pool.map(fetch, range(batch_size, count, batch_size)):
                results.extend(page["results"])
                print(f"{len(results)}/{count} checked", flush=True)
        report = {"count": count, "passed": sum(case["pass"] for case in results), "results": results}
        report_path.write_text(json.dumps(report, indent=2) + "\n")
        assert count > 200 and len({case["id"] for case in results}) == len(results) == count, report
        print(json.dumps({k: report[k] for k in ("count", "passed")}), flush=True)
        if report["passed"] != count:
            raise SystemExit(1)

    with tempfile.TemporaryDirectory(prefix=PREFIX) as directory:
        scope = Path(directory)
        target = scope / "supabase" / "functions"
        for folder in FUNCTIONS:
            shutil.copytree(REPO / "supabase" / "functions" / folder, target / folder)
        fixture = target / slug
        fixture.mkdir()
        for source, dest in (("hosted.ts", "index.ts"), ("matrix.ts", "matrix.ts"), ("run.ts", "run.ts")):
            text = (SOURCE / source).read_text()
            (fixture / dest).write_text(text.replace("../../functions/", "../").replace("QA_TOKEN_PLACEHOLDER", secret))

        def supabase(*args):
            subprocess.run(["supabase", "functions", *args, "--project-ref", PROJECT, "--yes"], cwd=scope, check=True)

        before = query("""select count(*) n from public.journal_entries where source_record_id like 'recQAAMT%'""")
        assert before == [{"n": 0}], before
        supabase("deploy", slug, "--use-api", "--no-verify-jwt")
        try:
            run_batched()
        finally:
            supabase("delete", slug)
            after = query("""select count(*) n from public.journal_entries where source_record_id like 'recQAAMT%'""")
            assert after == before, after
            print("Zero fixture journals remain in hosted develop.", flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
