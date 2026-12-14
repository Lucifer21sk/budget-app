
const API_URL = "https://api.frankfurter.dev/v2";

export async function getEurRate(currency, cache) {
    const from = String(currency).toUpperCase();

    // EUR is our base currency
    if (from === "EUR") {
        return {
            currency: "EUR",
            rate: 1,
            date: null
        };
    }

    // Reuse a rate already fetched during this request
    if (cache.has(from)) {
        return cache.get(from);
    }

    if (!/^[A-Z]{3}$/.test(from)) {
        throw new Error(`Invalid currency: ${from}`);
    }

    const response = await fetch(
        `${API_URL}/rate/${from}/EUR`
    );

    if (!response.ok) {
        throw new Error(
            `Could not retrieve ${from}/EUR exchange rate`
        );
    }

    const data = await response.json();

    const result = {
        currency: from,
        rate: data.rate,
        date: data.date
    };

    cache.set(from, result);

    return result;
}

export function convertToEur(amountCents, exchangeRate) {
    return Math.round(amountCents * exchangeRate);
}
