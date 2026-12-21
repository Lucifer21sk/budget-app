import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch


RUNNER = Path(__file__).resolve().parents[2] / ".github/scripts/ibkr-sync.py"
TOKEN, QUERY, REFERENCE = "123456789012345", "908471", "77889901010"
SECRETS = {
    "IBKR_SYNC_SECRET": "ab" * 32,
    "IBKR_FLEX_TOKEN": TOKEN,
    "IBKR_HISTORICAL_QUERY_ID": QUERY,
    "IBKR_VALUATION_QUERY_ID": QUERY,
    "GITHUB_RUN_ID": "789",
    "GITHUB_EVENT_NAME": "workflow_dispatch",
}
GENERATED = (
    f"<FlexStatementResponse><Status>Success</Status><ReferenceCode>{REFERENCE}</ReferenceCode>"
    "<url>https://untrusted.invalid</url></FlexStatementResponse>"
).encode()
PENDING = b"<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode></FlexStatementResponse>"
REPORT = b'<FlexQueryResponse><FlexStatements><FlexStatement accountId="private-fixture"/></FlexStatements></FlexQueryResponse>'


class RunnerTest(unittest.TestCase):
    def run_fixture(self, responses, env=SECRETS):
        requests = []
        outcome = iter(responses)
        scripted = runpy.run_path(str(RUNNER))
        logs = io.StringIO()

        class FakeHTTPS:
            def __init__(self, host, **_):
                self.host = host

            def request(self, method, path, headers, body=None):
                requests.append((self.host, method, path, headers, body))

            def getresponse(self):
                status, payload = next(outcome)
                response = type("Response", (), {
                    "__enter__": lambda self: self,
                    "__exit__": lambda *args: None,
                    "read": lambda self, size: payload[:size],
                })()
                response.status = status
                return response

            def close(self):
                pass

        with patch.object(http.client, "HTTPSConnection", FakeHTTPS), patch.dict(os.environ, env, clear=True), \
                patch.object(scripted["time"], "sleep"), contextlib.redirect_stdout(logs):
            result = scripted["main"]()
        for secret in (TOKEN, QUERY, REFERENCE, "private-fixture", "untrusted.invalid", SECRETS["IBKR_SYNC_SECRET"]):
            self.assertNotIn(secret, logs.getvalue())
        events = [json.loads(line) for line in logs.getvalue().splitlines()]
        for event in events:
            if event["category"] == "response_too_large":
                self.assertEqual(event["response_limit_bytes"], 650_000)
                self.assertEqual(event["response_bytes_at_least"], 650_001)
                self.assertNotIn("response_bytes", event)
        return result, [event["category"] for event in events], requests

    def test_historical_retrieval_and_upload(self):
        claim = b'{"job":{"id":12,"kind":"history","requested_from":"2026-01-01","requested_to":"2026-01-07","ranges":[{"from":"2026-01-01","to":"2026-01-07"}]}}'
        result, categories, requests = self.run_fixture([
            (200, claim), (204, b""), (200, GENERATED), (200, PENDING), (200, REPORT), (500, b""), (204, b"")
        ])
        self.assertEqual(result, 0)
        self.assertEqual(categories, ["report_requested", "report_pending", "report_retrieved", "report_imported"])
        self.assertIn("fd=20260101&td=20260107", requests[2][2])
        self.assertTrue(all(call[0] == "ndcdyn.interactivebrokers.com" for call in requests[2:5]))
        self.assertTrue(all(call[4] == REPORT and call[2].endswith("/report") for call in requests[-2:]))
        self.assertNotEqual(requests[-2][3]["X-Sync-Nonce"], requests[-1][3]["X-Sync-Nonce"])

    def test_holiday_unavailable_retries_expanded_boundaries_and_stops(self):
        ranges = [{"from": "2026-07-02", "to": "2026-07-03"}, {"from": "2026-07-02", "to": "2026-07-06"},
                  {"from": "2026-07-01", "to": "2026-07-07"}]
        claim = json.dumps({"job": {"id": 20, "kind": "history", "requested_from": "2026-07-02", "ranges": ranges}}).encode()
        unavailable = b"<FlexStatementResponse><Status>Fail</Status><ErrorCode>1003</ErrorCode></FlexStatementResponse>"
        result, categories, requests = self.run_fixture([
            (200, claim), (204, b""), (200, unavailable), (204, b""), (200, GENERATED), (200, unavailable),
            (204, b""), (200, GENERATED), (200, REPORT), (204, b"")
        ])
        self.assertEqual(result, 0)
        self.assertEqual(categories.count("ibkr_error"), 2)
        self.assertEqual([json.loads(call[4]) for call in requests if call[2].endswith("/range")], ranges)
        self.assertIn("fd=20260701&td=20260707", requests[-3][2])
        result, categories, requests = self.run_fixture([
            (200, claim), *([(204, b""), (200, unavailable)] * 3), (204, b"")
        ])
        self.assertEqual(result, 1)
        self.assertEqual(categories[-1], "statement_unavailable_1003")
        self.assertEqual(json.loads(requests[-1][4]), {"category": "statement_unavailable_1003"})

    def test_redirect_and_expired_token_report_failures(self):
        claim = b'{"job":{"id":13,"kind":"sync"}}'
        expired = b"<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode></FlexStatementResponse>"
        for status, body, expected in ((302, b"", "retrieval_failed"), (200, expired, "token_expired")):
            with self.subTest(status=status):
                result, _, requests = self.run_fixture([(200, claim), (status, body), (204, b"")])
                self.assertEqual(result, 1)
                self.assertEqual(len(requests), 3)
                self.assertEqual(json.loads(requests[-1][4]), {"category": expected})

    def test_unclaimed_schedule_does_not_contact_ibkr(self):
        result, categories, requests = self.run_fixture([(204, b"")], {**SECRETS, "GITHUB_EVENT_NAME": "schedule"})
        self.assertEqual((result, categories, len(requests)), (0, ["no_job"], 1))

    def test_definitive_report_rejection_is_not_retried_or_reported_again(self):
        claim = b'{"job":{"id":16,"kind":"connect"}}'
        result, categories, requests = self.run_fixture([
            (200, claim), (200, GENERATED), (200, REPORT), (422, b'{"code":"NAV_MISSING"}')
        ])
        self.assertEqual(result, 1)
        self.assertEqual(categories, ["report_requested", "report_retrieved", "report_rejected"])
        self.assertEqual(len(requests), 4)
        self.assertTrue(requests[-1][2].endswith("/report"))

    def test_oversized_response_retries_failure_callback_without_uploading_xml(self):
        claim = b'{"job":{"id":14,"kind":"connect"}}'
        result, categories, requests = self.run_fixture([
            (200, claim), (200, GENERATED), (200, b"x" * 650_100), (404, b""), (204, b"")
        ])
        self.assertEqual(result, 1)
        self.assertEqual(categories, ["report_requested", "response_too_large",
                                      "failure_callback_unavailable", "report_too_large"])
        self.assertTrue(all(call[2].endswith("/fail") for call in requests[-2:]))
        self.assertTrue(all(json.loads(call[4]) == {"category": "report_too_large"} for call in requests[-2:]))
        self.assertNotEqual(requests[-2][3]["X-Sync-Nonce"], requests[-1][3]["X-Sync-Nonce"])
        self.assertFalse(any(call[2].endswith("/report") for call in requests))

    def test_failure_auth_rejection_is_not_retried(self):
        claim = b'{"job":{"id":15,"kind":"connect"}}'
        result, categories, requests = self.run_fixture([(200, claim), (403, b""), (401, b"")])
        self.assertEqual((result, categories, len(requests)), (1, ["http_error", "failure_callback_auth_rejected"], 3))


if __name__ == "__main__":
    unittest.main()
