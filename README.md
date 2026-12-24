# DRIPZ Mainnet frontend

This is the Mainnet-only frontend candidate for the existing DRIPZ application. It does not deploy contracts or grant permission to launch real-value play. The original design, artwork, game mechanics, and verification evidence distinctions are retained.

## Install and check

Use Node.js 24 and npm, with the project in a separate production folder.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
npm run dev
```

Without production configuration the app deliberately displays a preparation screen and cannot submit a transaction. This is expected, not a broken install.

## After the programs and backend are ready

1. Copy `.env.example` to `.env.local` if it does not already exist. Replace the old test configuration entirely; never copy private credentials into browser variables.
2. Supply the actual deployed Core and Games public addresses, DRIPZ mint (existing frontend expects the legacy SPL Token program and 6 decimals), fully verified Pyth SOL/USD price-update account, public HTTPS RPC gateway URL, production Supabase publishable/anon key and URL, production profile and authenticated archive endpoints. If referrals are enabled, also configure the isolated production referral index. Do not use private Helius/Pyth/R2 credentials or a Supabase service role in any VITE variable.
3. Import the **actual** Anchor build IDLs from the matching deployed contract source:

```sh
npm run setup:mainnet -- /absolute/path/to/contract/target/idl
npm run check:launch
```

The import checks configured addresses and the full reviewed ABI (not documentation or generated metadata). If the final contract changes the ABI, stop and update the frontend and tests intentionally. The checked-in ABI schemas are comparison templates, not deployable/live IDLs. The selected Games variant depends on VITE_DRIPZ_REFERRALS_ENABLED.
4. Complete the release gates in MAINNET-REVIEW.md. Verify the production site on actual wallets and mobile browsers, including recovery, transaction limits, all claims, moderation, and responsible play.
5. Only when those gates are satisfied, set VITE_DRIPZ_MAINNET_TRANSACTIONS=1 and rebuild. VITE_DRIPZ_DAILY_CASE_ENABLED=0 intentionally remains off until the contract enforces the agreed daily minimum. Pending claims are recoverable through guarded sends once transactions are enabled.

```sh
npm run typecheck
npm test
npm run check:launch
npm run build
```

The build rejects missing configuration when transactions are enabled. Startup checks use finalized program accounts and the configured Mainnet database network before the application mounts. Read-only preflight does not certify the programs, wallet or external services.

Cloudflare: publish dist only after approval. The supplied Worker configuration has no routes assigned; do not deploy over a test or production site automatically. Keep server-side secrets in the appropriate secret store and protect the public RPC gateway with rate limiting and method controls. Review CSP against the final endpoints.

## Diagnostics

Use npm run check:price with the public Mainnet settings, and scripts/check-transaction-health.mjs with the same settings for read-only diagnostics. No diagnostic script submits a transaction. Browser transaction debug logging is restricted to local development.

Personal-play restrictions are website-side controls, not protocol-wide restrictions. Existing on-chain results and archive records remain authoritative; incomplete historical evidence is not presented as independent verification.
