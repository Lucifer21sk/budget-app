const groups = {
    "deposit,withdrawal": "Deposits and withdrawals", "buy,sell": "Buys and sells", dividend: "Dividends",
    reinvestment: "Dividend reinvestment", "tax,commission,fee": "Fees and taxes", conversion: "Currency conversions",
    corporate: "Corporate actions", "internal,transfer_unclassified,other": "Other brokerage activity"
};

export const transactionMarkup = `<form class="investment-filters">
                <label>Transaction type<select name="types"><option value="">All transactions</option>
                    ${Object.entries(groups).map(([key,title]) => `<option value="${key}">${title}</option>`).join("")}</select></label>
                <label>Instrument<select name="conid"><option value="">All instruments</option></select></label>
                <label>From<input type="date" name="from"></label><label>To<input type="date" name="to"></label>
                <button type="submit" class="secondary-button">Apply filters</button>
            </form><div data-transactions></div>
            <div class="income-actions">
                <button type="button" class="secondary-button" data-action="prev" disabled>Previous</button>
                <button type="button" class="secondary-button" data-action="next" disabled>Next</button>
            </div>`;
