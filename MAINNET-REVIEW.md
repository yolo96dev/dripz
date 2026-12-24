# Mainnet frontend conversion — release review

## Scope and decisions

Reviewed the uploaded source tree and deployment configuration, active routes, wallet and transaction paths, data helpers, stored-state namespaces, supplied SQL/function/index scripts, tests and static hosting. The full input inventory and source-change manifest are included with the update. Artwork, sound assets, and unchanged styling are retained; this is not a visual redesign. No program addresses or credentials were invented, no contracts or accounts were deployed, and no real transactions were sent.

Changes:
- Mainnet-only network/genesis, Explorer URLs, SIWS identity, image upload namespaces, startup validation, and explicit program/mint/Pyth/environment configuration.
- Actual live IDLs required. The previous deployment IDs are removed; normalized comparison schemas retain ABI requirements.
- Removed backup and generated-file clutter, obsolete integrations, unused alternate-chain dependencies, simulated games and Coinflip bot, and developer-only onboarding/exclusion shortcuts.
- All wallet transaction paths continue through shared validation, simulation, responsible play checks, explicit launch switch, cross-tab locks, durable submission intent, and no automatic retry after an uncertain wallet result. An updated browser with Web Locks and persistent browser storage is required for live sends.
- Pending recovery/finalized claim paths remain available when transactions are enabled, even if new play or daily openings are unavailable. Recreated dedicated weekly/airdrop recovery routes; transaction history stays on demand.
- Static hosting security headers and strict SPA fallback; no legacy fake API routing. Production deployment intentionally not configured.
- Supplied notification SQL targets Mainnet; the supplied referral index refuses writes/reads against the wrong database network. This is not a replacement for the full server migration.
- Maintained existing historical ImgBB image read compatibility for old user profiles. New uploads continue to target the R2-backed Edge Function. A new Mainnet wallet/account namespace is used where appropriate.
- Daily Case daily wager requirement is a contract/backend release item. Do not re-enable new openings before actual Mainnet eligibility enforcement is confirmed.

## Local verification

- Node 24, dependency install with lifecycle scripts disabled.
- TypeScript typecheck: PASS.
- Automated test suite: 128 passed, 0 failed. Includes the previous page hardening tests, transaction guard and recovery mocks, oracle evidence, Mainnet configuration, ABI validation and static Worker checks.
- Vite production build: PASS. Existing large assets/JavaScript bundles remain; warnings about chunk size are not suppressed.
- Missing-address transaction-enabled build and live preflight: correctly rejected before any live network operation.
- Dependency audit: safe compatible fixes reduced reported findings from 56 to 27 (6 low, 17 moderate, 4 high). Remaining advisories include transitive wallet/SDK, parser and tooling dependencies. This is not a vulnerability-free release. Review exact dependency paths, mitigations and supported replacements, and rerun npm audit before public launch; do not blindly force major SDK upgrades.
- No live Mainnet RPC, actual deployed IDL, wallet approval, browser interaction, load test, server-side authorization test, or end-to-end settlement was possible with the supplied frontend alone. Unit/mocked tests are not a security audit.

## Required launch gates

- Deploy/review Core and Games, PDAs, admin and upgrade authorities, mint/decimals, registration, fee and pool settings, wager bounds, timeout/cancellation/refund behavior, daily eligibility and referral ABI.
- Verify real oracle account and compatible receiver, drand/ORAO configuration and authorization history; keep missing independent historical evidence explicit.
- Separate Mainnet Supabase project/schema/functions: verify all RLS/RPC privileges, SIWS identity, production chain checks, wallet-bound roles, bans/mutes/moderation/notifications, responsible play, profile ownership, dedicated image quota/signatures/R2 path, chat event provenance, onboarding and referral indexing. Do not reuse test database tables with no network column. Do not execute included SQL automatically.
- Review Control Center, RPC gateway, private Helius/Pyth configuration, keeper, price pusher, payout and archival systems. Verify finalized archive completeness, historical authority snapshot limitations, reconciliation, backups and recovery. No private keys belong in frontend code or build output.
- Confirm real-wallet behavior for every game, tip, reward, claim, unstake, referral, profile, verification replay, lost confirmation and wallet switch; verify mobile layout and browser storage/locking behavior, and estimate RPC load.
- Resolve dependency security issues or document reviewed mitigations; re-audit after final IDLs and SDK choices. Obtain independent contract/security and applicable real-value gaming/regulatory review before launch (age, permitted locations, required disclosures and controls). A frontend check does not establish these.
- Only enable wallet transactions after all required gates pass. Keep testing and Mainnet folders, accounts, environment configuration and services isolated.
