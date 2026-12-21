import { validDate } from "../recurrence.mjs";
import { child, parseXml } from "./xml.mjs";

export class FlexError extends Error {
    constructor(message, retry = false) {
        super(message);
        this.retry = retry;
    }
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
    if (!id || !date || (!cancelled && (!code || amount === null))) return false;
    const fx = rate(code, base, row.fxRateToBase);
    const commissionCurrency = currency(row.ibCommissionCurrency) ?? code;
    return {
        source_id: `${prefix}:${id}`, date, type: category, cancelled: +cancelled, amended,
        conid: identifier(row.conid) && row.conid !== "0" ? row.conid : null,
        currency: code, amount, eur_cents: eurCents(amount, fx), fx_rate: fx,
        symbol: text(row.symbol), name: text(row.description), quantity: decimal(row.quantity),
        price: decimal(row.tradePrice), commission: decimal(row.ibCommission),
        commission_currency: commissionCurrency,
        commission_eur_cents: eurCents(row.ibCommission, commissionCurrency === code ? fx : commissionCurrency === "EUR" ? "1" : null),
        realized_cents: eurCents(row.fifoPnlRealized, fx)
    };
}

function holding(row, base) {
    const code = currency(row.currency);
    const fx = rate(code, base, row.fxRateToBase);
    const conid = identifier(row.conid);
    const quantity = decimal(row.position);
    if (!conid || !code || quantity === null) throw new FlexError("Open Positions is missing Conid, Currency or Quantity.");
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
    const root = parseXml(xml);
    const statements = child(root, "FlexStatements")?.children.filter(node => node.name === "FlexStatement") ?? [];
    if (root.name !== "FlexQueryResponse" || statements.length !== 1) {
        throw new FlexError("Use an XML Activity Flex Query for exactly one IBKR account.");
    }
    const statement = statements[0];
    const account = identifier(statement.attrs.accountId);
    const from = flexDate(statement.attrs.fromDate);
    const to = flexDate(statement.attrs.toDate);
    const info = child(statement, "AccountInformation")?.attrs;
    const base = currency(info?.currency ?? info?.baseCurrency);
    if (!account || !from || !to || from > to || !base) {
        throw new FlexError("Report needs the account ID, report dates and Account Information base currency.");
    }
    for (const section of statement.children) {
        if ([section, ...section.children].some(node => node.attrs.accountId && node.attrs.accountId !== account)) {
            throw new FlexError("Report contains multiple accounts.");
        }
    }
    const sectionNames = ["Trades", "CashTransactions", "CorporateActions", "Transfers", "TransactionFees"];
    if (!child(statement, "Trades") || !child(statement, "CashTransactions")) {
        throw new FlexError("Enable Trades and Cash Transactions in the Activity Flex Query.");
    }
    if (!history && (!child(statement, "EquitySummaryInBase") || !child(statement, "CashReport") || !child(statement, "OpenPositions"))) {
        throw new FlexError("The valuation query needs NAV in Base, Cash Report and Open Positions.");
    }
    const transactions = new Map();
    let warnings = 0;
    for (const section of sectionNames) {
        for (const node of rows(statement, section)) {
            const item = transaction(node, base);
            if (item === false) { warnings++; continue; }
            if (!item) continue;
            if (item.type === "transfer_unclassified") warnings++;
            const previous = transactions.get(item.source_id);
            const priority = entry => entry.amended ? 2 : entry.cancelled ? 1 : 0;
            if (!previous || priority(item) >= priority(previous)) transactions.set(item.source_id, item);
        }
    }
    const snapshots = new Map();
    for (const node of rows(statement, "EquitySummaryInBase")) {
        const row = node.attrs;
        const date = flexDate(row.reportDate);
        const nav = decimal(row.total);
        if (!date || nav === null || row.model) continue;
        if (snapshots.has(date)) throw new FlexError("NAV in Base contains duplicate account valuations.");
        snapshots.set(date, { date, nav, base, nav_cents: eurCents(nav, base === "EUR" ? "1" : null) });
    }
    const latest = [...snapshots.values()].sort((a, b) => b.date.localeCompare(a.date))[0];
    if (!history && !latest) throw new FlexError("NAV in Base needs Report Date and Total.");
    if (latest?.date === to && child(statement, "OpenPositions") && child(statement, "CashReport")) {
        const holdings = rows(statement, "OpenPositions").filter(node =>
            node.name === "OpenPosition" && (!node.attrs.levelOfDetail || node.attrs.levelOfDetail.toUpperCase() === "SUMMARY") && !node.attrs.model);
        const positions = holdings.map(node => holding(node.attrs, base));
        if (new Set(positions.map(item => item.conid)).size !== positions.length) {
            throw new FlexError("Configure Open Positions at Summary level without model subdivisions.");
        }
        latest.holdings = positions;
        const cash = rows(statement, "CashReport").filter(node => node.name === "CashReportCurrency" && !node.attrs.model &&
            ["", "total"].includes((node.attrs.segment ?? "").trim().toLowerCase()));
        const baseSummary = cash.find(node => node.attrs.currency === "BASE_SUMMARY");
        latest.cash_report_total = decimal(baseSummary?.attrs.endingCash);
        latest.cash_report_cents = eurCents(latest.cash_report_total, base === "EUR" ? "1" : null);
        latest.cash = cash.filter(node => currency(node.attrs.currency)).map(({ attrs: row }) => ({
            currency: row.currency, balance: decimal(row.endingCash),
            eur_cents: eurCents(row.endingCash, rate(row.currency, base, row.fxRateToBase))
        }));
        if (new Set(latest.cash.map(item => item.currency)).size !== latest.cash.length ||
            (!latest.cash.length && latest.cash_report_total === null) ||
            latest.cash.some(item => item.balance === null)) {
            throw new FlexError("Cash Report needs unique currency totals and Ending Cash.");
        }
        const navChange = child(statement, "ChangeInNAV");
        const actual = navChange?.attrs.startingValue !== undefined ? navChange.attrs
            : navChange?.children.find(node => !node.attrs.model)?.attrs;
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
                from, to, realized_cents: eurCents(actual.realized ?? actual.realizedPnl, fx),
                fx_cents: eurCents(actual.forexTranslation, fx),
                profit_cents: reconciled ? closing - capital : null,
                simple_return: reconciled && capital > 0 ? (closing - capital) / capital * 100 : null
            };
        }
    }
    if (!history && !latest.holdings) throw new FlexError("Report needs closing NAV, positions and cash from the same statement date.");
    return { account, base, from, to, warnings, transactions: [...transactions.values()], snapshots: [...snapshots.values()] };
}
