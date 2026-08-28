# Agentic Commerce Copilot

Grows a merchant's revenue **and** makes them transactable by an AI buyer — built on Razorpay
test-mode APIs, with every money action bounded, gated, and audited.

It combines four of the brief's example directions into one working slice:

| Direction | Where it lives |
|---|---|
| **Agent-readable catalog** | `GET /api/catalog` — machine-readable products, prices, stock, and the merchant's autonomous-transaction policy, so *any* AI shopping agent (not just this UI) can query it. |
| **Conversational in-app checkout** | `POST /api/chat` + the chat UI — browse, add to cart, ask for a discount, checkout. |
| **Upsell & cross-sell agent** | `agent.upsellFor()` — suggests catalog-defined complementary items, capped at 2 per turn. |
| **Campaign orchestrator (guardrails)** | `lib/guardrails.js` — every proposed money action is evaluated against merchant policy *before* any Razorpay call is made. |

## The bar this hits

- **Explainable** — every decision (`APPROVE` / `ESCALATE` / `REJECT`) carries a plain-English `explanation` and the `rule` that fired.
- **Bounded** — the merchant sets `max_autonomous_order_value` and `max_autonomous_discount_pct` in `data/catalog.json`. The agent literally cannot exceed these on its own.
- **Gated** — anything above policy is `ESCALATE`d: the agent stops, no Razorpay call happens, and it tells the buyer a human needs to sign off.
- **Audit trail** — `lib/audit.js` appends every event (catalog access, cart change, upsell shown, discount proposed, checkout decision, order created, failure, recovery) to `data/audit.log` and serves it live at `GET /api/audit`. The right-hand panel in the UI renders it in real time.
- **One failure handled gracefully** — `lib/razorpay-client.js` simulates an occasional Razorpay order-creation timeout (~12% of checkouts, or force it with `FORCE_FAIL_ONCE=1`). On failure the agent does **not** retry blindly or fail the checkout — it falls back to creating a payment link instead, logs both the failure and the successful recovery as distinct audit events, and still gets the buyer to a working payment.

## Run it

```bash
npm install        # already run — express, razorpay SDK, dotenv
npm start           # http://localhost:3000
```

No Razorpay keys needed to demo — it runs in **mock mode** by default (deterministic fake
`order_...` / `plink_...` IDs, realistic latency). To hit real Razorpay **test-mode** APIs:

```bash
cp .env.example .env
# fill in RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (test mode, from the Razorpay dashboard)
npm start
```

No other code changes are needed — `lib/razorpay-client.js` detects the env vars and switches
from mock to the real SDK automatically.

## Demo script

1. Open the app. The header shows the live policy (`Max order ₹5000 · Max discount 15% · mock`).
2. **"show me the catalog"** → agent-readable product list, logged as `CATALOG_ACCESSED`.
3. **"add candle"** → adds `CANDLE-JAR-01`, then proactively upsells a bounded set of cross-sell items (`UPSELL_SUGGESTED`).
4. **"can I get a discount"** → agent proposes 20%, which is above the 15% policy cap → `ESCALATE`, visible in the audit panel with the exact rule and reasoning, offers the in-policy 15% instead.
5. **"checkout"** → **"Confirm checkout →"** → guardrails re-evaluate the final amount, `APPROVE`, and a Razorpay test-mode order (or payment link, if the simulated failure fires) is created. Watch the audit panel light up with `CHECKOUT_DECISION → APPROVE`, then either `ORDER_CREATED` or the `PAYMENT_METHOD_FAILED` → `PAYMENT_METHOD_FALLBACK_SUCCEEDED` pair.
6. Set `FORCE_FAIL_ONCE=1` in `.env` and restart to force the failure path on the very next checkout, if you want to guarantee it during a demo.

## Architecture

```
data/catalog.json      merchant's agent-readable catalog + policy (source of truth)
lib/agent.js            rule-based NLU (intents), upsell logic — no external LLM required
lib/guardrails.js        policy engine: APPROVE / ESCALATE / REJECT, with reasons
lib/audit.js             append-only audit trail (memory + data/audit.log)
lib/razorpay-client.js   real SDK (test mode) or mock; order creation w/ payment-link fallback
server.js                Express routes tying it together
public/index.html        chat UI + live audit trail panel
```

## Where this plugs into the bigger protocol race

`GET /api/catalog` is deliberately shaped like a minimal building block for agent-to-agent
commerce protocols (NPCI's UAP, ACP, AP2, x402): structured products, explicit currency, and a
`policies` block an external AI buyer agent can read to know *up front* what it's allowed to
transact autonomously versus what needs a human in the loop — before it ever calls checkout.
The guardrail/audit layer here is protocol-agnostic on purpose, so it could sit behind any of
those instead of this repo's own `/api/chat` and `/api/checkout`.

## Extending this

- Swap `lib/agent.js`'s rule-based parser for an LLM call if you want freer-form conversation — the guardrail/audit layer doesn't change.
- Add a webhook receiver for `payment.captured` to close the loop and log `PAYMENT_CONFIRMED`.
- Persist `data/catalog.json` policy fields as merchant-editable settings instead of a static file.
