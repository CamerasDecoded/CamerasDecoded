/* Stripe Payment Link price lookup (cross-check only, never the
 * amount source — see ledger-logic.js for why the plan -> price
 * mapping is the source and this is the verification).
 *
 * One call per run: GET /v1/payment_links?limit=100, expanding each
 * link's first line-item price. The config/payments Firestore doc
 * maps plan -> buy.stripe.com URL; PaymentLink objects carry the
 * same `url`, so the job matches plan -> live price by URL and
 * compares the live unit_amount to the repo mapping.
 *
 * No dependency: Node 20's global fetch + Basic auth (secret key as
 * the username). Returns a Map url -> {amountCents, currency}, or
 * null when Stripe cannot be reached / the key is absent — the
 * caller then records from the mapping with stripeVerified:false
 * and says so loudly, never failing the run on a Stripe outage.
 */
"use strict";

const STRIPE_API = "https://api.stripe.com/v1/payment_links?limit=100&expand[]=data.line_items.data.price";

/** Pure parse: Stripe list response -> Map url -> price. Unit-tested
 * without network. A link with no line-item price is skipped. */
function parsePaymentLinksResponse(json) {
  const out = new Map();
  const links = (json && Array.isArray(json.data)) ? json.data : [];
  for (const link of links) {
    if (!link || typeof link.url !== "string") continue;
    const items = link.line_items && Array.isArray(link.line_items.data)
      ? link.line_items.data : [];
    const price = items.length > 0 ? items[0].price : null;
    if (!price || typeof price.unit_amount !== "number") continue;
    out.set(link.url, { amountCents: price.unit_amount, currency: price.currency || "usd" });
  }
  return out;
}

/**
 * @param {string} apiKey Stripe secret key (repo secret STRIPE_SECRET_KEY)
 * @param {function} fetchImpl injectable fetch (global fetch by default)
 * @returns {Promise<Map|null>} url -> price, or null when unavailable
 */
async function fetchPaymentLinkPrices(apiKey, fetchImpl) {
  const fetchFn = fetchImpl || fetch;
  if (!apiKey) return null;
  let res;
  try {
    res = await fetchFn(STRIPE_API, {
      method: "GET",
      headers: {
        Authorization: "Basic " + Buffer.from(apiKey + ":").toString("base64"),
      },
    });
  } catch (e) {
    console.log(new Date().toISOString(), "!!!", "Stripe Payment Links lookup failed (network):", (e && e.message) || e, "— proceeding mapping-only, stripeVerified:false");
    return null;
  }
  if (!res.ok) {
    console.log(new Date().toISOString(), "!!!", "Stripe Payment Links lookup failed: HTTP " + res.status + " — proceeding mapping-only, stripeVerified:false");
    return null;
  }
  let json;
  try {
    json = await res.json();
  } catch (e) {
    console.log(new Date().toISOString(), "!!!", "Stripe Payment Links lookup: bad JSON — proceeding mapping-only, stripeVerified:false");
    return null;
  }
  return parsePaymentLinksResponse(json);
}

module.exports = { fetchPaymentLinkPrices, parsePaymentLinksResponse };
