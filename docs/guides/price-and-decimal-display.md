# Price and Decimal Display Standard

> Issue #1248 · Canonical formatting rules for Stellar native XLM and whitelisted SEP-41 / Stellar Asset Contract (SAC) payment tokens across ElcareHub.

**Canonical implementation:**
- [`frontend/elcarehub-app/src/lib/amount.ts`](../../frontend/elcarehub-app/src/lib/amount.ts) (`baseToDecimalString`, `formatDecimalString`, `formatAmount`, `formatTokenAmount`, `baseUnitsStringToBigInt`)
- [`frontend/elcarehub-app/src/lib/format.ts`](../../frontend/elcarehub-app/src/lib/format.ts) (`formatAssetDisplay`)
- [`frontend/elcarehub-app/src/lib/settlement.ts`](../../frontend/elcarehub-app/src/lib/settlement.ts) (`calculateSettlementPreview`)
- [`frontend/elcarehub-app/src/config/tokens.ts`](../../frontend/elcarehub-app/src/config/tokens.ts) (`SUPPORTED_TOKENS`, `getTokenConfigByAddress`, `getAssetIdentity`)

---

## 1. On-Chain Representation & Token Precision

On Stellar / Soroban:
- **Native XLM and Stellar Asset Contracts (SACs)** always have **7 decimal places** ($1\text{ XLM} = 10^7\text{ stroops}$).
- **Custom SEP-41 tokens** declare their decimal precision dynamically via `decimals() -> u32` (ElcareHub supports `0–18` decimal places).
- All contract prices, bids, offers, fees, and royalty payouts are stored on-chain as signed `i128` base units (`bigint` in JavaScript/TypeScript).
- **Never** convert raw base-unit values through `Number` or `parseFloat` prior to formatting; IEEE-754 doubles lose integer precision above `Number.MAX_SAFE_INTEGER` ($\approx 9 \times 10^{15}$ base units, or ~900M XLM) and lose fractional digits when total significant digits exceed 15.

---

## 2. Standard Display Rules

| Case | Rule | Example (`en-US`) | Example (`de-DE`) |
|------|------|-------------------|-------------------|
| **Display precision** | Use `token.decimals` by default and strip insignificant trailing fractional zeros. Never pad arbitrary fixed zeros unless explicitly required by a table column. | `15_500_000n` (7 dec) → `1.55 XLM`<br>`10_000_000n` → `1 XLM` | `1,55 XLM`<br>`1 XLM` |
| **Token symbol** | Always render the resolved token symbol after a single space (`<amount> <SYMBOL>`). Never default an unrecognized contract address to `XLM`; use `UNKNOWN` or explicit fallback metadata so assets are never conflated. | `50_000_000n` (USDC) → `5 USDC`<br>unknown addr → `5 UNKNOWN` | `5 USDC` |
| **Thousands grouping** | Group whole-number digits using `Intl.NumberFormat(locale, { maximumFractionDigits: 0 })` on `BigInt`, preserving exact digits across the full `i128` range. | `12_345_678_900_000n` → `1,234,567.89 XLM` | `1.234.567,89 XLM` |
| **Zero (`0n`)** | Render `"0 <SYMBOL>"` without trailing decimals and never `"-0"`. | `0n` → `0 XLM` | `0 XLM` |
| **Negative values** | Prefix with the locale minus sign (`-`), preserving sign even when the whole part is `0`. | `-1n` → `-0.0000001 XLM`<br>`-12_500_000_000n` → `-1,250 XLM` | `-0,0000001 XLM`<br>`-1.250 XLM` |
| **Dust (non-zero below display precision)** | **No UI may silently round a non-zero value to `"0"`.** At full token precision (`maxFractionDigits` omitted), full fractional digits are shown (`0.0000001 XLM`). When a caller sets a smaller `maxFractionDigits` and half-up rounding collapses a non-zero amount to `0`, `formatDecimalString` emits an explicit dust indicator (`< 0.01 XLM` for positive dust, `> -0.01 XLM` for negative dust), or exact precision if `dustMode: "exact"` is requested. | `1n`, `maxFractionDigits: 2` → `< 0.01 XLM`<br>`-1n`, `maxFractionDigits: 2` → `> -0.01 XLM` | `< 0,01 XLM`<br>`> -0,01 XLM` |
| **Extremely large values (`i128` max)** | Format whole digits via `BigInt` (`Intl.NumberFormat.format(BigInt)`), never `Number`, and concatenate localized decimal separator + fractional string. | `MAX_I128` (7 dec) → `17,014,118,346,046,923,173,168,730,371,588.4105727 XLM` | `17.014.118.346.046.923.173.168.730.371.588,4105727 XLM` |

---

## 3. Formatter Reuse Matrix

| Layer / Component | Canonical Formatter Used | Notes |
|---|---|---|
| `lib/amount.ts` | `formatDecimalString`, `formatAmount`, `formatTokenAmount` | Single source of truth; pure `BigInt`/string math ($O(D)$ time/space, bounded `Intl.NumberFormat` locale cache). |
| `lib/format.ts` | `formatAssetDisplay` → delegates to `formatDecimalString` | Preserves pre-converted display strings with identical grouping, locale separator, and dust protection. |
| `lib/settlement.ts` & `CheckoutModal.tsx` | `calculateSettlementPreview(..., tokenDecimals)` → `formatAmount` | All settlement line items (item price, protocol fee, royalties, seller proceeds, buyer total) use exact token decimals. |
| `ListingCard.tsx`, `FeaturedListings.tsx`, `BiddingPanel.tsx`, `OfferPanel.tsx`, `PriceHistoryChart.tsx`, `lib/watchlist.ts`, `app/auctions`, `app/dashboard`, `app/offers`, `app/offers/incoming` | `formatAmount` / `formatTokenAmount` + `baseUnitsStringToBigInt` | Unified grouping, symbol resolution, and zero-dust-rounding guarantee across cards, modals, charts, and notifications. |
