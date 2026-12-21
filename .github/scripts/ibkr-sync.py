import http.client
import hashlib
import hmac
import json
import os
import re
import secrets
import socket
import ssl
import sys
import time
import urllib.parse
import xml.etree.ElementTree as ET

HOST = "ndcdyn.interactivebrokers.com"
WORKER_HOST = "budget-app-api-production.patrik-pejchal.workers.dev"
BASE_PATH = "/AccountManagement/FlexWebService/"
POLL_ATTEMPTS = 8
POLL_INTERVAL_SECONDS = 7
MAX_XML_BYTES = 650_000
DOCUMENTED_CODES = {"1001", *(str(code) for code in range(1003, 1022))}
# Only retry documented generation/pacing conditions on retrieval.
PENDING_CODES = {"1018", "1019", "1021"}
USER_AGENT = f"BudgetApp-Sync/1.0 (Python/{sys.version_info.major}.{sys.version_info.minor}; GitHub Actions)"


class NoDoctype(ET.TreeBuilder):
    def doctype(self, name, pubid, system):
        raise ET.ParseError("DOCTYPE is not allowed")


def log(operation, started, category, http_status=None, xml_status=None, error_code=None, *, size=None):
    event = {
        "operation": operation,
        "http_status": http_status,
        "elapsed_ms": round((time.monotonic() - started) * 1000),
        "xml_status": xml_status,
        "ibkr_error_code": error_code,
        "category": category,
    }
    if size is not None:
        event["response_limit_bytes"] = MAX_XML_BYTES
        field = "response_bytes_at_least" if size > MAX_XML_BYTES else "response_bytes"
        event[field] = size
    print(json.dumps(event), flush=True)


def request(operation, token, query, date_range=None):
    started = time.monotonic()
    status = None
    try:
        # Direct HTTPS: no proxy environment, redirect handler or HTTP debug output.
        fields = {"t": token, "q": query, "v": "3"}
        if date_range:
            fields.update(zip(("fd", "td"), date_range))
        params = urllib.parse.urlencode(fields)
        connection = http.client.HTTPSConnection(HOST, timeout=15, context=ssl.create_default_context())
        try:
            connection.request("GET", BASE_PATH + operation + "?" + params, headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/xml, text/xml",
                "Cache-Control": "no-cache, no-store",
            })
            with connection.getresponse() as response:
                status = response.status
                if status in {301, 302, 303, 307, 308}:
                    log(operation, started, "redirect_blocked", status)
                    return "failed", None
                if status != 200:
                    log(operation, started, "http_error", status)
                    return "failed", None
                body = response.read(MAX_XML_BYTES + 1)
        finally:
            connection.close()

        if len(body) > MAX_XML_BYTES:
            log(operation, started, "response_too_large", status, size=len(body))
            return "report_too_large", None

        root = ET.fromstring(body, parser=ET.XMLParser(target=NoDoctype()))
        if operation == "GetStatement" and root.tag == "FlexQueryResponse":
            if root.find("./FlexStatements/FlexStatement") is not None:
                log(operation, started, "report_retrieved", status, size=len(body))
                return "success", body
            log(operation, started, "invalid_flex_report", status)
            return "failed", None
        if root.tag != "FlexStatementResponse":
            log(operation, started, "unexpected_xml", status)
            return "failed", None

        xml_status = root.findtext("Status", "").strip()
        xml_status = xml_status if xml_status in {"Success", "Fail", "Warn"} else "unknown"
        code = root.findtext("ErrorCode", "").strip()
        if code:
            pending = operation == "GetStatement" and code in PENDING_CODES
            log(operation, started, "report_pending" if pending else "ibkr_error", status, xml_status,
                code if code in DOCUMENTED_CODES else "unknown")
            if pending:
                return "pending", None
            if code == "1003":
                return "statement_unavailable_1003", None
            if code == "1012":
                return "token_expired", None
            if code in {"1011", "1013", "1014", "1015"}:
                return "credentials_rejected", None
            return "failed", None

        reference = root.findtext("ReferenceCode", "").strip()
        if operation == "SendRequest" and xml_status == "Success" and re.fullmatch(r"[0-9]{1,32}", reference):
            log(operation, started, "report_requested", status, xml_status)
            return "success", reference
        log(operation, started, "unexpected_xml", status, xml_status)
        return "failed", None
    except TimeoutError:
        category = "timeout"
    except socket.gaierror:
        category = "dns_failure"
    except ssl.SSLError:
        category = "tls_failure"
    except (OSError, http.client.HTTPException):
        category = "network_failure"
    except ET.ParseError:
        category = "invalid_xml"
    except Exception:
        category = "unexpected_error"
    log(operation, started, category, status)
    return "failed", None


def callback(action, key, run, job, payload):
    timestamp = str(time.time_ns() // 1_000_000)
    nonce = secrets.token_hex(16)
    digest = hashlib.sha256(payload).hexdigest()
    message = "\n".join(("ibkr-sync-v1", action, timestamp, nonce, run, job, digest))
    signature = hmac.new(key, message.encode("ascii"), hashlib.sha256).hexdigest()
    connection = http.client.HTTPSConnection(WORKER_HOST, timeout=30, context=ssl.create_default_context())
    try:
        connection.request("POST", "/api/service/ibkr/" + action, body=payload, headers={
            "User-Agent": USER_AGENT,
            "Content-Type": "application/xml" if action == "report" else "application/json",
            "X-Sync-Time": timestamp, "X-Sync-Nonce": nonce,
            "X-Sync-Run": run, "X-Sync-Job": job, "X-Sync-Signature": signature,
        })
        with connection.getresponse() as response:
            if action == "claim" and response.status == 200:
                reply = response.read(2049)
                if len(reply) > 2048:
                    return 502, None
                return 200, json.loads(reply)
            return response.status, None
    finally:
        connection.close()


def retrieve_report(token, query, date_range):
    result, reference = request("SendRequest", token, query, date_range)
    if result != "success":
        return result, None
    started = time.monotonic()
    for _ in range(POLL_ATTEMPTS):
        time.sleep(POLL_INTERVAL_SECONDS)
        result, report = request("GetStatement", token, reference)
        if result != "pending":
            return result, report
    log("GetStatement", started, "polling_exhausted")
    return "failed", None


def upload_report(key, run, job_id, report):
    started = time.monotonic()
    # Retry a lost upload response once with a fresh nonce and identical bytes.
    for attempt in range(2):
        try:
            status, _ = callback("report", key, run, job_id, report)
        except (OSError, http.client.HTTPException):
            status = None
        if status == 204:
            log("Import", started, "report_imported", status)
            return None
        if status == 422:
            log("Import", started, "report_rejected", status)
            return "worker_rejected_report"
        if status is not None and status < 500:
            break
        if attempt == 0:
            time.sleep(2)
    log("Import", started, "upload_failed", status)
    return "upload_failed"


def synchronize(key, run, job):
    token = os.environ.get("IBKR_FLEX_TOKEN", "")
    history = job["kind"] == "history"
    query = os.environ.get("IBKR_HISTORICAL_QUERY_ID" if history else "IBKR_VALUATION_QUERY_ID", "")
    if not re.fullmatch(r"[0-9]{1,64}", token) or not re.fullmatch(r"[0-9]{1,32}", query):
        return "missing_secrets"

    job_id = str(job["id"])
    ranges = job.get("ranges", [])[:3] if history and job.get("requested_from") else [None]
    if not ranges:
        return "history_range_unavailable"
    for attempt, candidate in enumerate(ranges):
        date_range = None
        if candidate:
            started = time.monotonic()
            payload = json.dumps(candidate).encode("ascii")
            status, _ = callback("range", key, run, job_id, payload)
            if status != 204:
                log("HistoricalRange", started, "range_not_recorded", status)
                return "history_range_unavailable"
            date_range = tuple(candidate[field].replace("-", "") for field in ("from", "to"))
        if attempt:
            time.sleep(POLL_INTERVAL_SECONDS)
        result, report = retrieve_report(token, query, date_range)
        if result == "success":
            return upload_report(key, run, job_id, report)
        if result != "statement_unavailable_1003" or not candidate:
            if result == "failed" or (result == "statement_unavailable_1003" and not history):
                return "retrieval_failed"
            return result
    return "statement_unavailable_1003"


def report_failure(key, run, job, error):
    started = time.monotonic()
    payload = json.dumps({"category": error}).encode("ascii")
    for attempt in range(3):
        try:
            status, _ = callback("fail", key, run, job, payload)
        except (OSError, http.client.HTTPException):
            status = None
        if status == 204:
            log("FailureCallback", started, error, status)
            return
        category = {
            401: "failure_callback_auth_rejected",
            404: "failure_callback_unavailable",
            409: "failure_callback_job_conflict",
        }.get(status, "failure_callback_not_confirmed")
        log("FailureCallback", started, category, status)
        retryable = status is None or status in {404, 429} or status >= 500
        if not retryable or attempt == 2:
            return
        time.sleep(2 * (attempt + 1))


def main():
    started = time.monotonic()
    secret = os.environ.get("IBKR_SYNC_SECRET", "")
    run = os.environ.get("GITHUB_RUN_ID", "")
    job_id = os.environ.get("IBKR_SYNC_JOB") or "0"
    if not re.fullmatch(r"[0-9a-f]{64}", secret) or not re.fullmatch(r"[1-9][0-9]{0,19}", run) or not re.fullmatch(r"0|[1-9][0-9]{0,14}", job_id):
        log("Claim", started, "missing_or_invalid_configuration")
        return 1
    key = bytes.fromhex(secret)
    source = "schedule" if os.environ.get("GITHUB_EVENT_NAME") == "schedule" else "manual"
    status, reply = callback("claim", key, run, job_id, json.dumps({"source": source}).encode("ascii"))
    if status == 204:
        log("Claim", started, "no_job", status)
        return 0
    if status != 200:
        log("Claim", started, "claim_failed", status)
        return 1
    job = reply["job"]
    try:
        error = synchronize(key, run, job)
    except Exception:
        error = "retrieval_failed"
    if error is None:
        return 0
    if error == "worker_rejected_report":
        return 1
    report_failure(key, run, str(job["id"]), error)
    return 1


if __name__ == "__main__":
    try:
        exit_code = main()
    except Exception:
        log("Workflow", time.monotonic(), "unexpected_error")
        exit_code = 1
    sys.exit(exit_code)
