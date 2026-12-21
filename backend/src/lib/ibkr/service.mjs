import { child, parseXml } from "./xml.mjs";
import { FlexError } from "./report.mjs";

const endpoint = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/";
const temporary = new Set(["1001", "1003", "1004", "1005", "1006", "1007", "1008", "1009", "1018", "1019", "1021"]);
const documentedCodes = new Set(["1001", ...Array.from({ length: 19 }, (_, i) => String(1003 + i))]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const messages = {
    1011: "IBKR credentials or query ID were rejected.",
    1012: "Your IBKR Flex token has expired. Replace it in settings.",
    1013: "IBKR rejected the request due to the Flex token's IP restriction.",
    1014: "IBKR rejected the query ID.",
    1015: "IBKR rejected the Flex token.",
    1017: "IBKR could not find this report request.",
    1018: "IBKR is rate limiting Flex requests.",
    1019: "IBKR is still generating the report."
};

function failureCategory(error, signal) {
    if (signal?.aborted || error?.name === "TimeoutError") return "timeout";
    // Runtime messages can contain the full URL. Match known signatures, never emit them.
    const message = typeof error?.message === "string" ? error.message.split(/https?:\/\//i, 1)[0] : "";
    if (/unsupported cache mode|cache.*RequestInitializerDict.*not implemented|redirect.*(?:not supported|invalid enumeration)/i.test(message)) {
        return "unsupported_fetch_configuration";
    }
    const code = error?.cause?.code ?? error?.code;
    if (["ENOTFOUND", "EAI_AGAIN"].includes(code) || /DNS (?:lookup|resolution)|could not resolve/i.test(message)) return "dns_failure";
    if (["CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(code) ||
        /(?:TLS|SSL) (?:handshake|error)|certificate (?:verify|verification) failed/i.test(message)) return "tls_failure";
    if (error?.name === "TypeError" && /fetch failed|network (?:error|connection lost)|connection (?:reset|refused)/i.test(message)) {
        return "network_failure";
    }
    return "unexpected_runtime_error";
}

function transportError(category) {
    if (category === "unsupported_fetch_configuration") return new FlexError("The Worker rejected the IBKR fetch configuration.");
    if (category === "timeout") return new FlexError("The IBKR request timed out. The request will be retried.", true);
    if (category === "unexpected_runtime_error") return new FlexError("An unexpected error occurred while requesting IBKR.", true);
    return new FlexError("Could not reach IBKR. The request will be retried.", true);
}

async function boundedBody(response) {
    if (Number(response.headers.get("content-length")) > 650_000) {
        await response.body?.cancel();
        throw new FlexError("Report is too large for this Worker. Use a smaller Flex date range.");
    }
    if (!response.body) throw new FlexError("IBKR returned an empty response.", true);
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0;
    let xml = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return xml + decoder.decode();
            length += value.byteLength;
            if (length > 650_000) throw new FlexError("Report is too large for this Worker. Use a smaller Flex date range.");
            xml += decoder.decode(value, { stream: true });
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
}

export async function fetchFlex({ token, query, reference, from, to }, request = fetch, log = () => {}) {
    const operation = reference ? "GetStatement" : "SendRequest";
    const started = Date.now();
    const url = new URL(operation, endpoint);
    const args = { t: token, q: reference ?? query, v: "3" };
    if (!reference && from && to) {
        args.fd = from.replaceAll("-", "");
        args.td = to.replaceAll("-", "");
    }
    url.search = new URLSearchParams(args);
    let response, signal;
    const logResult = (category, code) => log({
        operation, category, elapsedMs: Date.now() - started,
        ...(response && { status: response.status }),
        ...(code && { ibkrCode: documentedCodes.has(code) ? code : "unknown" })
    });
    try {
        signal = AbortSignal.timeout(12_000);
        response = await request(url, {
            redirect: "manual", cache: "no-store", signal,
            headers: { "User-Agent": "BudgetApp/1.0", "Accept": "application/xml, text/xml" }
        });
    } catch (error) {
        const category = failureCategory(error, signal);
        logResult(category);
        throw transportError(category);
    }
    if (redirectStatuses.has(response.status)) {
        logResult("http_redirect");
        await response.body?.cancel().catch(() => {});
        throw new FlexError("IBKR redirected the request. The redirect was blocked to protect your credentials.");
    }
    if (!response.ok) {
        logResult("http_error");
        await response.body?.cancel().catch(() => {});
        throw new FlexError("IBKR returned an HTTP error.", response.status === 429 || response.status >= 500);
    }
    let xml;
    try { xml = await boundedBody(response); }
    catch (error) {
        const category = error instanceof FlexError ? "invalid_response" : failureCategory(error, signal);
        logResult(category);
        if (error instanceof FlexError) throw error;
        throw transportError(category);
    }
    // Let the report parser validate generated data. Never follow the response URL.
    if (reference && /^\s*(?:<\?xml[^?]*\?>\s*)?<FlexQueryResponse\b/.test(xml)) {
        logResult("http_success");
        return { xml };
    }
    let envelope;
    try { envelope = parseXml(xml); }
    catch {
        logResult("invalid_response");
        throw new FlexError("IBKR did not return valid Flex XML. Check the query format.");
    }
    const code = child(envelope, "ErrorCode")?.text.trim();
    if (code) {
        logResult("ibkr_xml_error", code);
        throw new FlexError(Object.hasOwn(messages, code) ? messages[code] : "IBKR could not generate the requested report.", temporary.has(code));
    }
    const value = child(envelope, "ReferenceCode")?.text.trim();
    if (!reference && child(envelope, "Status")?.text.trim() === "Success" && /^\d{1,32}$/.test(value ?? "")) {
        logResult("http_success");
        return { reference: value };
    }
    logResult("invalid_response");
    throw new FlexError("IBKR returned an unexpected Flex response.");
}
