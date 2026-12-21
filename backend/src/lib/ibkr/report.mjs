import { validDate } from "../recurrence.mjs";
import { child, FlexXmlLimitError, parseXml } from "./xml.mjs";

export class FlexError extends Error {
    constructor(message, retry = false) {
        super(message);
        this.retry = retry;
    }
}

const reportErrors = Object.freeze({
    XML_INVALID: ["invalid_xml", "The report is not supported UTF-8 Flex XML."],
    XML_LIMIT: ["xml_limit", "The report exceeds the XML parser limits. Request a smaller date range."],
    STATEMENT_SCHEMA: ["unexpected_schema", "Use an XML Activity Flex Query for exactly one IBKR account."],
    MULTIPLE_ACCOUNTS: ["unexpected_schema", "Report contains multiple accounts."],
    STATEMENT_FIELDS: ["missing_attributes", "The statement needs Account ID and valid From Date and To Date."],
    ACCOUNT_INFORMATION_MISSING: ["missing_section", "Enable Account Information."],
    ACCOUNT_CURRENCY_MISSING: ["missing_attributes", "Account Information needs Currency (account base currency)."],
    TRADES_MISSING: ["missing_section", "Enable Trades at Executions level."],
    CASH_TRANSACTIONS_MISSING: ["missing_section", "Enable Cash Transactions."],
    NAV_MISSING: ["missing_section", "Enable Net Asset Value (NAV) in Base."],
    OPEN_POSITIONS_MISSING: ["missing_section", "Enable Open Positions at Summary level."],
    CASH_REPORT_MISSING: ["missing_section", "Enable Cash Report."],
    NAV_SCHEMA: ["unexpected_schema", "NAV in Base needs account-level valuations by report date."],
    NAV_FIELDS: ["missing_attributes", "NAV in Base needs valid Report Date and Total."],
    NAV_DUPLICATE: ["unexpected_schema", "NAV in Base contains duplicate account valuations."],
    POSITION_FIELDS: ["missing_attributes", "Open Positions is missing Conid, Currency or Quantity."],
    POSITION_SCHEMA: ["unexpected_schema", "Configure Open Positions at Summary level without model subdivisions."],
    CASH_SCHEMA: ["unexpected_schema", "Cash Report needs unique account-level currency totals."],
    CASH_FIELDS: ["missing_attributes", "Cash Report needs Currency and numeric Ending Cash."],
    VALUATION_DATE_MISMATCH: ["valuation_date_mismatch", "Closing NAV, positions and cash must be from the same statement end date."],
    PARSER_ERROR: ["unexpected_schema", "The Flex report could not be validated."]
});

export class FlexReportError extends FlexError {
    constructor(code) {
        super(reportErrors[code][1]);
        this.code = code;
    }
}

export function flexReportDiagnostic(error) {
    const code = error instanceof FlexReportError && Object.hasOwn(reportErrors, error.code) ? error.code : "PARSER_ERROR";
    const [category, message] = reportErrors[code];
    return { code, category, message };
}

function requireSection(statement, name, code) {
    const section = child(statement, name);
    if (!section) throw new FlexReportError(code);
    return section;
}

function verifyReportDate(row, date) {
    if (row.reportDate && flexDate(row.reportDate) !== date) throw new FlexReportError("VALUATION_DATE_MISMATCH");
}

export function flexDate(value) {
    if (typeof value !== "string") return null;
    const raw = value.split(/[;T ]/)[0];
    const date = /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}` : raw;
    return validDate(date) ? date : null;
}

export function decimal(value) {
    const string = String(value ?? "").trim();
    return /^[-+]?\d{1,20}(?:\.\d{1,18})?$/.test(string) ? string.replace(/^\+/, "") : null;
}

function scaled(value) {
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
    return [BigInt(whole + fraction) * (negative ? -1n : 1n), 10n ** BigInt(fraction.length)];
}

export function eurCents(amount, rate) {
    const raw = decimal(amount);
    const multiplier = decimal(rate);
    if (raw === null || multiplier === null) return null;
    const [units, divisor] = scaled(raw);
    const [factor, scale] = scaled(multiplier);
    if (factor <= 0n) return null;
    const numerator = units * factor * 100n;
    const denominator = divisor * scale;
    const absolute = numerator < 0n ? -numerator : numerator;
    const cents = Number((absolute + denominator / 2n) / denominator) * (numerator < 0n ? -1 : 1);
    return Number.isSafeInteger(cents) ? cents || 0 : null;
}

const currency = value => /^[A-Z]{3}$/.test(value ?? "") ? value : null;
const identifier = value => /^[a-zA-Z0-9._:-]{1,80}$/.test(value ?? "") ? value : null;
const stableId = value => value !== "0" ? identifier(value) : null;
const text = value => String(value ?? "").trim().slice(0, 180);
const rows = (parent, name) => child(parent, name)?.children ?? [];
const rate = (code, base, reported) => code === "EUR" ? "1" : base === "EUR" ? decimal(reported) : null;
const select = (row, key, alt) => row[key] || row[alt];

export function classifyCash(row) {
    const type = text(row.type).toLowerCase();
    const description = text(row.description).toLowerCase();
    if (/transfer|deposit|withdrawal/.test(type)) {
        if (/internal|journal|acats|position transfer|securities transfer/.test(`${type} ${description}`)) return "internal";
        const external = /\b(?:electronic fund[s]? transfer|bank wire|wire transfer|sepa|ach|direct debit|bank deposit|bank withdrawal|check deposit)\b/.test(description);
        if (external && /^(deposits?\s*(?:&|and|\/)\s*withdrawals?|deposits?|withdrawals?)$/.test(type)) {
            if (Number(row.amount) > 0) return "deposit";
            if (Number(row.amount) < 0) return "withdrawal";
        }
        return "transfer_unclassified";
    }
    if (/withholding tax/.test(type)) return "tax";
    if (/dividend reinvestment/.test(type)) return "reinvestment";
    if (/payments? in lieu/.test(type)) return "other";
    if (/dividend/.test(type)) return "dividend";
    if (/commission/.test(type)) return "commission";
    if (/fee/.test(type)) return "fee";
    if (/forex|currency conversion/.test(type)) return "conversion";
    return "other";
}

function transaction(node, base) {
    const row = node.attrs;
    const trade = node.name === "Trade";
    const action = node.name === "CorporateAction";
    const transfer = node.name === "Transfer";
    const fee = node.name === "TransactionFee";
    if (trade && row.levelOfDetail && !["EXECUTION", "TRADE"].includes(row.levelOfDetail.toUpperCase())) return null;
    const codes = new Set(`${row.notes ?? ""} ${row.code ?? ""}`.split(/[;,\s]+/));
    const category = trade
        ? row.assetCategory === "CASH" || row.assetCategory === "FX" ? "conversion"
            : row.buySell === "BUY" && (codes.has("R") || codes.has("DRIP")) ? "reinvestment"
                : ({ BUY: "buy", SELL: "sell" }[row.buySell] ?? "other")
        : action ? "corporate" : transfer ? "internal" : fee ? "fee" : classifyCash(row);
    const prefix = trade ? "trade" : action ? "corporate" : transfer ? "transfer" : fee ? "fee" : "cash";
    const correction = trade && stableId(row.origTradeID);
    const cancelled = /^(cancel|canceled|cancelled)$/i.test(row.status ?? "") || codes.has("Ca");
    const amended = Boolean(correction && !cancelled && (codes.has("Co") || /^(corrected|amended)$/i.test(row.status ?? "")));
    const id = correction || (trade && stableId(row.tradeID)) || stableId(row.transactionID) || stableId(row.actionID);
    const external = category === "deposit" || category === "withdrawal";
    const date = flexDate(select(row, "tradeDate", "dateTime") || row.date || (external ? null : row.reportDate));
    const code = currency(row.currency);
    const amount = decimal(trade ? row.proceeds ?? row.tradeMoney : row.amount ?? row.positionAmount);
    if (!id) return "missing_identifier";
    if (!date) return "missing_date";
    if (!cancelled && (!code || amount === null)) return "missing_amount_or_currency";
    const fx = rate(code, base, row.fxRateToBase);
    const commissionCurrency = currency(row.ibCommissionCurrency) ?? code;
    return {
        source_id: `${prefix}:${id}`, date, type: category, cancelled: +cancelled, amended,
        conid: identifier(row.conid) && row.conid !== "0" ? row.conid : null,
        broker_type: trade ? null : text(row.type),
        currency: code, amount, eur_cents: eurCents(amount, fx), fx_rate: fx,
        symbol: text(row.symbol), name: text(row.description), quantity: decimal(row.quantity),
        price: decimal(row.tradePrice), commission: decimal(row.ibCommission),
        commission_currency: commissionCurrency,
        commission_eur_cents: eurCents(row.ibCommission, commissionCurrency === code ? fx : commissionCurrency === "EUR" ? "1" : null),
        open_close: trade ? text(row.openCloseIndicator) : null,
        realized: trade ? decimal(row.fifoPnlRealized) : null,
        realized_cents: eurCents(row.fifoPnlRealized, fx)
    };
}

function holding(row, base) {
    const code = currency(row.currency);
    const fx = rate(code, base, row.fxRateToBase);
    const conid = identifier(row.conid);
    const quantity = decimal(row.position);
    if (!conid || !code || quantity === null) throw new FlexReportError("POSITION_FIELDS");
    return {
        conid, symbol: text(row.symbol), name: text(row.description), asset: text(row.assetCategory),
        exchange: text(row.listingExchange), currency: code, quantity,
        average: decimal(row.costBasisPrice), cost: decimal(row.costBasisMoney),
        price: decimal(row.markPrice), value: decimal(row.positionValue), fx_rate: fx,
        eur_cents: eurCents(row.positionValue, fx), unrealized_cents: eurCents(row.fifoPnlUnrealized, fx),
        cost_cents: eurCents(row.costBasisMoney, fx)
    };
}

export function parseFlexReport(xml, { history = false } = {}) {
    let root;
    try { root = parseXml(xml); }
    catch (error) { throw new FlexReportError(error instanceof FlexXmlLimitError ? "XML_LIMIT" : "XML_INVALID"); }
    const statements = child(root, "FlexStatements")?.children.filter(node => node.name === "FlexStatement") ?? [];
    if (root.name !== "FlexQueryResponse" || statements.length !== 1) {
        throw new FlexReportError("STATEMENT_SCHEMA");
    }
    const statement = statements[0];
    const account = identifier(statement.attrs.accountId);
    const from = flexDate(statement.attrs.fromDate);
    const to = flexDate(statement.attrs.toDate);
    if (!account || !from || !to || from > to) throw new FlexReportError("STATEMENT_FIELDS");
    const info = requireSection(statement, "AccountInformation", "ACCOUNT_INFORMATION_MISSING").attrs;
    const base = currency(info.currency ?? info.baseCurrency);
    if (!base) throw new FlexReportError("ACCOUNT_CURRENCY_MISSING");
    for (const section of statement.children) {
        if ([section, ...section.children].some(node => node.attrs.accountId && node.attrs.accountId !== account)) {
            throw new FlexReportError("MULTIPLE_ACCOUNTS");
        }
    }
    const sectionNames = ["Trades", "CashTransactions", "CorporateActions", "Transfers", "TransactionFees"];
    requireSection(statement, "Trades", "TRADES_MISSING");
    requireSection(statement, "CashTransactions", "CASH_TRANSACTIONS_MISSING");
    if (!history) {
        requireSection(statement, "EquitySummaryInBase", "NAV_MISSING");
        requireSection(statement, "OpenPositions", "OPEN_POSITIONS_MISSING");
        requireSection(statement, "CashReport", "CASH_REPORT_MISSING");
    }
    const transactions = new Map();
    let warnings = 0;
    const change = child(statement, "ChangeInNAV");
    const changeRows = change ? [change, ...change.children].map(node => node.attrs).filter(row => !row.model &&
        ["startingValue", "assetTransfers", "linkingAdjustments"].some(field => Object.hasOwn(row, field))) : [];
    const capital = changeRows.length === 1 ? changeRows[0] : null;
    const capitalIssues = [];
    if (!change) capitalIssues.push("change_in_nav_absent");
    else if (!capital) capitalIssues.push("change_in_nav_row_unverified");
    else {
        if (decimal(capital.assetTransfers) == null) capitalIssues.push("asset_transfers_missing");
        if (decimal(capital.linkingAdjustments) == null) capitalIssues.push("linking_adjustments_missing");
        if ((capital.fromDate && flexDate(capital.fromDate) !== from) || (capital.toDate && flexDate(capital.toDate) !== to)) {
            capitalIssues.push("change_in_nav_date_mismatch");
        }
    }
    const capitalKnown = capitalIssues.length === 0;
    const evidence = { trades: true, cash: true, valuation: false, capital: capitalKnown,
        capital_issues: capitalIssues, capital_adjustment: [capital?.assetTransfers, capital?.linkingAdjustments]
            .some(value => decimal(value) != null && Number(value) !== 0), warnings: {} };
    const warn = (section, category) => {
        warnings++;
        const key = `${section}:${category}`;
        evidence.warnings[key] = (evidence.warnings[key] ?? 0) + 1;
    };
    for (const section of sectionNames) {
        const group = section === "Trades" ? "trade" : section === "CashTransactions" ? "cash" : "other";
        const sectionRows = rows(statement, section);
        if (group === "trade" && sectionRows.length && !sectionRows.some(node => node.name === "Trade" &&
            (!node.attrs.levelOfDetail || ["EXECUTION", "TRADE"].includes(node.attrs.levelOfDetail.toUpperCase())))) {
            warn("trade", "unsupported_rows");
            evidence.trades = false;
        }
        for (const node of sectionRows) {
            if ((group === "trade" && node.name !== "Trade") || (group === "cash" && node.name !== "CashTransaction")) {
                if (group === "trade" && ["Order", "Lot"].includes(node.name)) continue;
                warn(group, "unsupported_rows");
                if (group === "trade") evidence.trades = false;
                else evidence.cash = false;
                continue;
            }
            const item = transaction(node, base);
            if (typeof item === "string") {
                warn(group, item);
                if (group === "trade") evidence.trades = false;
                if (group === "cash") evidence.cash = false;
                continue;
            }
            if (!item) continue;
            if (!item.cancelled && ((group === "cash" && !item.broker_type) ||
                (group === "trade" && (!node.attrs.assetCategory || !["BUY", "SELL"].includes(node.attrs.buySell))))) {
                warn(group, "missing_type");
                if (group === "trade") evidence.trades = false;
                else evidence.cash = false;
            }
            if (item.type === "transfer_unclassified") warn("cash", "ambiguous_transfer");
            if (group === "trade" && item.type !== "conversion" && !item.cancelled &&
                item.open_close !== "O" && item.realized == null) warn("trade", "missing_realized");
            const previous = transactions.get(item.source_id);
            const priority = entry => entry.amended ? 2 : entry.cancelled ? 1 : 0;
            if (!previous || priority(item) >= priority(previous)) transactions.set(item.source_id, item);
        }
    }
    const snapshots = new Map();
    const navRows = rows(statement, "EquitySummaryInBase").filter(node =>
        node.name === "EquitySummaryByReportDateInBase" && !node.attrs.model);
    if (!history && !navRows.length) throw new FlexReportError("NAV_SCHEMA");
    for (const node of navRows) {
        const row = node.attrs;
        const date = flexDate(row.reportDate);
        const nav = decimal(row.total);
        if (!date || nav === null) {
            if (!history) throw new FlexReportError("NAV_FIELDS");
            continue;
        }
        if (snapshots.has(date)) throw new FlexReportError("NAV_DUPLICATE");
        snapshots.set(date, { date, nav, base, nav_cents: eurCents(nav, base === "EUR" ? "1" : null) });
    }
    const latest = [...snapshots.values()].sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!history && latest.date !== to) throw new FlexReportError("VALUATION_DATE_MISMATCH");
    if (latest?.date === to && child(statement, "OpenPositions") && child(statement, "CashReport")) {
        const positionRows = rows(statement, "OpenPositions");
        const holdings = positionRows.filter(node =>
            node.name === "OpenPosition" && (!node.attrs.levelOfDetail || node.attrs.levelOfDetail.toUpperCase() === "SUMMARY") && !node.attrs.model);
        if (positionRows.length && !holdings.length) throw new FlexReportError("POSITION_SCHEMA");
        const positions = holdings.map(({ attrs }) => {
            verifyReportDate(attrs, to);
            return holding(attrs, base);
        });
        if (new Set(positions.map(item => item.conid)).size !== positions.length) {
            throw new FlexReportError("POSITION_SCHEMA");
        }
        latest.holdings = positions;
        const cash = rows(statement, "CashReport").filter(node => node.name === "CashReportCurrency" && !node.attrs.model &&
            ["", "total"].includes((node.attrs.segment ?? "").trim().toLowerCase()));
        if (!cash.length || new Set(cash.map(node => node.attrs.currency)).size !== cash.length) {
            throw new FlexReportError("CASH_SCHEMA");
        }
        for (const { attrs } of cash) {
            verifyReportDate(attrs, to);
            if ((attrs.currency !== "BASE_SUMMARY" && !currency(attrs.currency)) || decimal(attrs.endingCash) === null) {
                throw new FlexReportError("CASH_FIELDS");
            }
        }
        const baseSummary = cash.find(node => node.attrs.currency === "BASE_SUMMARY");
        latest.cash_report_total = decimal(baseSummary?.attrs.endingCash);
        latest.cash_report_cents = eurCents(latest.cash_report_total, base === "EUR" ? "1" : null);
        latest.cash = cash.filter(node => currency(node.attrs.currency)).map(({ attrs: row }) => ({
            currency: row.currency, balance: decimal(row.endingCash),
            eur_cents: eurCents(row.endingCash, rate(row.currency, base, row.fxRateToBase))
        }));
        const actual = capitalIssues.includes("change_in_nav_date_mismatch") ? null : capital;
        if (actual) {
            const fx = base === "EUR" ? "1" : null;
            const opening = eurCents(actual.startingValue, fx);
            const closing = eurCents(actual.endingValue, fx);
            const cashFlows = eurCents(actual.depositsWithdrawals, fx);
            const assetFlows = eurCents(actual.assetTransfers, fx);
            const links = eurCents(actual.linkingAdjustments, fx);
            const internalFlows = eurCents(actual.internalCashTransfers, fx);
            const reconciled = closing !== null && closing === latest.nav_cents && internalFlows === 0 &&
                [opening, cashFlows, assetFlows, links].every(value => value !== null);
            const capital = reconciled ? opening + cashFlows + assetFlows + links : null;
            latest.performance = {
                capital_adjustment: Number(assetFlows ?? 0) !== 0 || Number(links ?? 0) !== 0,
                from, to, realized_cents: eurCents(actual.realized ?? actual.realizedPnl, fx),
                fx_cents: eurCents(actual.forexTranslation, fx),
                profit_cents: reconciled ? closing - capital : null,
                simple_return: reconciled && capital > 0 ? (closing - capital) / capital * 100 : null
            };
        }
    }
    evidence.valuation = [...snapshots.values()].some(snapshot => snapshot.nav != null);
    return { account, base, from, to, warnings, evidence, transactions: [...transactions.values()], snapshots: [...snapshots.values()] };
}
