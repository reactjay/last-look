# Last Look

**Confidential grant settlement on Stellar.** Pay grantees publicly. Keep amounts private. Give your auditor a key.

Confidential Tokens on Stellar hide amounts and balances but keep counterparties public. That's exactly what a foundation needs: *"I want you to know I paid this person, just not how much."* But nobody has shipped the operational workflow around them: registering, batching, getting money to non-crypto grantees, backing up openings, and showing an auditor the numbers. Last Look is that workflow.

**Who it's for:** foundations, grant programs and DAOs that must show who they fund and prove the total to an auditor, without publishing what each grantee got.

## What it does

| Step | Who | What happens |
|---|---|---|
| **Create treasury** | Foundation | Registers a confidential balance for the foundation. |
| **Add funds** | Foundation | Public XLM is deposited into the confidential balance. The pool size is public, like announcing an endowment. |
| **New batch** | Foundation | Enter grantees in a table or paste from a spreadsheet, review "what the public sees vs. what you see", then confirm with a passkey. |
| **Execution** | Console | Per grantee: create and register a claim account, then a **confidential transfer**. Publishes a **signed public record** (names, addresses, tx hashes, on-chain commitments, no amounts). An interrupted batch can be retried: it asks the ledger what already arrived, so nobody is paid twice. |
| **Claim link** | Grantee | Opens a link. Their browser unlocks the amount and checks it against the payment's commitment. They withdraw **all or part** to a new or existing wallet. The first withdrawal can bind a passkey, and the server then requires its signature for every later one. |
| **Auditor key** | Auditor | Pastes an `llvk1_…` key. The browser decrypts the openings and checks each one against the payment itself, read directly from Stellar on testnet. Read-only: it can't move funds. |
| **Encrypted backup** | Foundation | Exports the treasury key, balance openings and claim links, encrypted with a **passkey (WebAuthn PRF)** or a passphrase. |

## How the auditor key works

```
C_i           = v_i·G + r_i·H     the token's own on-chain commitment (`c_transfer`, Grumpkin curve)
public record = { name, address, tx hash, C_i } + ΣC_i + Enc_K(all openings (v_i, r_i)) + treasury signature
auditor key   = llvk1_<batch>_<K>
```

The auditor's browser checks that:

1. The record is unaltered and signed by the treasury key.
2. Each transaction exists, succeeded, and is a confidential transfer on the right token from the treasury to that grantee, carrying exactly `C_i`.
3. No transaction is listed twice.
4. Each `C_i` opens to the stated amount.
5. The amounts add up to the declared total.

`C_i` comes from the payment, not from a side record, so the foundation can't show an auditor a different amount for a payment it made. A test signs a false record and confirms the audit rejects it. The auditor's key stays in their browser.

What this doesn't prove: that the batch lists *every* payment the treasury made, or that a treasury address belongs to a given foundation. The report says so.

## Opening backups

The SDK docs warn that losing an opening means losing the ability to spend. A grantmaker can't run on "hope the laptop survives". So Last Look:

- Treats openings as first-class state: per-account `StateEngine` stores on testnet, ledger state in sim.
- Exports everything in one AES-256-GCM file. The key comes from the operator's passkey (WebAuthn PRF → HKDF-SHA256) or from a passphrase (PBKDF2-SHA256, 600k rounds).
- Restores from the Security page.

On testnet, confidential keys are derived from the Stellar signer (SEP-53 signer root, signed twice and compared, never persisted), so the same account key regenerates the same confidential keys on any machine.

## Public demo

**https://last-look-kappa.vercel.app**

The hosted demo is the same app with the console and the simulated ledger running inside your browser (`src/demo.ts`). Nothing is sent to a server, and visitors can't see each other's data. The **Audit** page has a "Load testnet example" button that checks two real testnet payments. Its auditor key is published on purpose: the grantees are fictional.

The real console isn't hosted, because it holds custody keys and has no login. Build the demo with `VITE_DEMO=1 pnpm vite build`.

## How to run

Needs Node 22 or newer and pnpm 11. No environment variables or accounts are required.

```bash
pnpm install
pnpm dev          # API on :8787, UI on http://localhost:5173
pnpm test         # crypto + end-to-end console tests
```

The default engine is a **local simulation** that enforces the confidential-token rules: registration, public deposit and withdraw, committed transfers, receiving → spendable merge, and balance checks. It runs instantly, so the demo always works.

### Testnet mode

Uses OpenZeppelin's `stellar-confidential` contracts through [`stellar-confidential-token-sdk`](https://github.com/brozorec/stellar-confidential-token-sdk), pinned to commit `aad1706`, with UltraHonk proofs generated in Node.

```bash
pnpm deploy:testnet    # once: our own token and auditor key, saved to data/testnet-deployment.json
pnpm testnet:run       # the whole workflow from the command line, resumable
pnpm build && pnpm testnet   # the console on http://localhost:8787
```

Our own deployment is live on testnet:

| Contract | Address |
|---|---|
| Confidential XLM token | [`CC4EMLFWYDBANLEGGRGGC4SXVGNYFWCUFSJWXLEUOGD3A7T3PWJMORUX`](https://stellar.expert/explorer/testnet/contract/CC4EMLFWYDBANLEGGRGGC4SXVGNYFWCUFSJWXLEUOGD3A7T3PWJMORUX) |
| Auditor registry | [`CAEBPTROZG5N337Q6NXB5SRNV2AHMDEDMHAPEF4YBQGJXEITN6RRLANL`](https://stellar.expert/explorer/testnet/contract/CAEBPTROZG5N337Q6NXB5SRNV2AHMDEDMHAPEF4YBQGJXEITN6RRLANL) |

Why our own: every token has a protocol auditor key that opens all its amounts, and the public demo token's is published. `data/testnet-deployment.json` holds ours, so keep it private and backed up.

### A real run on testnet (29 December 2026)

| Step | Transaction | Amount on-chain |
|---|---|---|
| Register the treasury | [`35d8164c…`](https://stellar.expert/explorer/testnet/tx/35d8164c751aa8de2394936de76ac3af9da9aba9a93ac8c455643c923526d875) | none |
| Deposit | [`b3d1be60…`](https://stellar.expert/explorer/testnet/tx/b3d1be60d3e8321deb485e5a53242403ac2b588ccd0d7bf00fac215a1f9519f7) | 5,000 XLM, public |
| Pay River Valley Free Clinic | [`0f3ad5e7…`](https://stellar.expert/explorer/testnet/tx/0f3ad5e7ffb257e4a14ed4a657ee4a3cf203487215c8d6c903a56f66d35fa3d9) | **hidden** |
| Pay Open Maps Cooperative | [`8522c989…`](https://stellar.expert/explorer/testnet/tx/8522c989c191d694af2373224efe6e583e162697f7110027d5cf74fd2ca99e0b) | **hidden** |
| Clinic withdraws part | [`a0aa6d88…`](https://stellar.expert/explorer/testnet/tx/a0aa6d882ece1ea176527891fdcd124e2fbbaebaa697c7fc844c0b33d88aef8d) | 300 XLM, public |

The audit then read both payments back from Stellar and passed every check, for a total of 1,730 XLM. The grantees are fictional. The signed public record is in [`demo/testnet-run.json`](demo/testnet-run.json).

## Layout

```
shared/   pedersen.ts (commitments) · manifest.ts (public record + auditor key + audit) · chain.ts (reads Stellar) · claim.ts · backup.ts
server/   console.ts (workflow) · webauthn.ts · engine/sim.ts · engine/testnet.ts · index.ts (API)
scripts/  deploy-testnet.ts · testnet-run.ts · record-demo.ts
src/      React UI: Overview, New batch, Batch, Public ledger, Audit, Security, Claim
test/     crypto.test.ts · console.test.ts
```

## Demo script (3 min)

A narrated-by-caption backup video of this walkthrough (local simulation) is in [`demo/last-look-demo.mp4`](demo/last-look-demo.mp4). Rebuild it with `pnpm record:demo`.

1. **Overview.** Create "Northwind Community Foundation", add 5,000 XLM, and point out that the deposit is public.
2. **New batch.** Four grantees are prefilled. Review shows *public sees "hidden"* next to *you see amounts*. Send.
3. **Batch page.** Flip **Your view / Public view**. Copy a claim link.
4. **Public ledger.** Four confidential payments with addresses and no amounts. "Try to find the amount."
5. **Claim link** (new tab). The grantee sees 1,250 XLM and "Amount matches the payment", creates a wallet, and withdraws only 300 so the total stays private.
6. **Audit.** "Test it" from the batch page shows Verified, the total of 2,655.5 XLM, and every row confirmed.
7. **Security.** Add a passkey and export an encrypted backup. That's the opening-loss answer.

## Honest limits

- The console is a single-operator server that holds custody keys, has no login, and only listens on this computer. The operator's passkey is a confirmation step in the browser, not a server check. Production needs real auth, an HSM or KMS, and a separate public host for claim links.
- Claim accounts are custodial. The foundation keeps a copy of each claim link so it can resend one, and the link key is sent to the server when a grantee withdraws, because the server builds the proof. A passkey smart wallet with proofs in the grantee's browser is the next step.
- Withdrawals to a regular wallet are public. Claim addresses are listed next to names, so withdrawing everything reveals the grant. The page warns about this and offers partial withdrawals.
- Whoever holds the token's protocol auditor key can open every amount on that token.
- Neither the SDK nor this code is audited.
