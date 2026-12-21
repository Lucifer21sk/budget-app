import { child, parseXml } from "./xml.mjs";
import { FlexError } from "./report.mjs";

const endpoint = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/";
const temporary = new Set(["1001", "1003", "1004", "1005", "1006", "1007", "1008", "1009", "1018", "1019", "1021"]);
const messages = {
    1011: "IBKR credentials or query ID were rejected.",
    1012: "Your IBKR Flex token has expired. Replace it in settings.",
    1014: "IBKR rejected the query ID.",
    1015: "IBKR rejected the Flex token.",
    1017: "IBKR could not find this report request.",
    1018: "IBKR is rate limiting Flex requests.",
    1019: "IBKR is still generating the report."
};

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

export async function fetchFlex({ token, query, reference, from, to }, request = fetch) {
    const url = new URL(reference ? "GetStatement" : "SendRequest", endpoint);
    const args = { t: token, q: reference ?? query, v: "3" };
    if (!reference && from && to) {
        args.fd = from.replaceAll("-", "");
        args.td = to.replaceAll("-", "");
    }
    url.search = new URLSearchParams(args);
    let response;
    try {
        response = await request(url, {
            redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
            headers: { "User-Agent": "BudgetApp/1.0", "Accept": "application/xml, text/xml" }
        });
    } catch {
        // Never propagate fetch errors: they can include the credential-bearing URL.
        throw new FlexError("Could not reach IBKR. The request will be retried.", true);
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw new FlexError("IBKR returned an HTTP error.", response.status === 429 || response.status >= 500);
    }
    let xml;
    try { xml = await boundedBody(response); }
    catch (error) {
        if (error instanceof FlexError) throw error;
        throw new FlexError("IBKR returned an unreadable report.", true);
    }
    // Let the report parser validate generated data. Never follow the response URL.
    if (reference && /^\s*(?:<\?xml[^?]*\?>\s*)?<FlexQueryResponse\b/.test(xml)) return { xml };
    let envelope;
    try { envelope = parseXml(xml); }
    catch { throw new FlexError("IBKR did not return valid Flex XML. Check the query format."); }
    const code = child(envelope, "ErrorCode")?.text.trim();
    if (code) throw new FlexError(messages[code] ?? "IBKR could not generate the requested report.", temporary.has(code));
    const value = child(envelope, "ReferenceCode")?.text.trim();
    if (!reference && child(envelope, "Status")?.text.trim() === "Success" && /^\d{1,32}$/.test(value ?? "")) {
        return { reference: value };
    }
    throw new FlexError("IBKR returned an unexpected Flex response.");
}
