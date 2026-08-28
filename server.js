require('dotenv').config();
const express = require('express');
const path = require('path');

const catalogData = require('./data/catalog.json');
const agent = require('./lib/agent');
const guardrails = require('./lib/guardrails');
const audit = require('./lib/audit');
const rzp = require('./lib/razorpay-client');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory session carts, keyed by a session id the client generates.
const sessions = {};
function getSession(id) {
  if (!sessions[id]) sessions[id] = { cart: [] };
  return sessions[id];
}

// ---------------------------------------------------------------------------
// 1. AGENT-READABLE CATALOG
// Any AI buyer / shopping agent can GET this and know exactly what's for
// sale, at what price, and what the merchant's autonomous-transaction
// policy is — no scraping, no guesswork.
// ---------------------------------------------------------------------------
app.get('/api/catalog', (req, res) => {
  audit.log({
    type: 'CATALOG_ACCESSED',
    actor: req.query.agent || 'unknown-agent',
    explanation: 'Agent-readable catalog served (products, prices, stock, autonomous-transaction policy).'
  });
  res.json(catalogData);
});

// ---------------------------------------------------------------------------
// 2. CONVERSATIONAL IN-APP CHECKOUT
// ---------------------------------------------------------------------------
app.post('/api/chat', (req, res) => {
  const { sessionId, message } = req.body;
  if (!sessionId || !message) return res.status(400).json({ error: 'sessionId and message are required' });

  const session = getSession(sessionId);
  const parsed = agent.parseIntent(message);
  let reply = '';
  let extras = {};

  switch (parsed.intent) {
    case 'GREET':
      reply = `Hi! I'm the shopping assistant for ${catalogData.merchant.name}. Ask me what we sell, or tell me what you'd like to add to your cart.`;
      break;

    case 'BROWSE':
      reply = `Here's what we have:\n${agent.renderCatalog()}`;
      break;

    case 'PRODUCT_INFO':
      reply = `${parsed.product.name} — ₹${parsed.product.price}\n${parsed.product.description}\nSay "add ${parsed.product.sku}" to put it in your cart.`;
      break;

    case 'ADD_TO_CART': {
      const existing = session.cart.find(c => c.sku === parsed.product.sku);
      if (existing) existing.qty += 1;
      else session.cart.push({ sku: parsed.product.sku, qty: 1 });

      audit.log({
        type: 'CART_UPDATED',
        sessionId,
        sku: parsed.product.sku,
        explanation: `Added 1x ${parsed.product.name} to cart at buyer's explicit request.`
      });

      reply = `Added ${parsed.product.name} (₹${parsed.product.price}) to your cart.`;

      const upsells = agent.upsellFor(session.cart);
      if (upsells.length) {
        reply += `\n\nPeople who buy this often add: ${upsells.map(u => `${u.name} (₹${u.price})`).join(', ')}. Want me to add one?`;
        audit.log({
          type: 'UPSELL_SUGGESTED',
          sessionId,
          suggested: upsells.map(u => u.sku),
          explanation: `Cross-sell suggested based on catalog's cross_sell_skus mapping for items already in cart (bounded to max 2 suggestions).`
        });
      }
      extras.cart = session.cart;
      break;
    }

    case 'VIEW_CART': {
      const total = agent.cartTotal(session.cart);
      reply = session.cart.length
        ? session.cart.map(c => {
            const p = agent.catalog.products.find(pp => pp.sku === c.sku);
            return `${c.qty}x ${p.name} — ₹${p.price * c.qty}`;
          }).join('\n') + `\n\nTotal: ₹${total}`
        : 'Your cart is empty.';
      extras.cart = session.cart;
      break;
    }

    case 'REQUEST_DISCOUNT': {
      // A discount request is itself a proposed money action — it goes
      // through guardrails even before checkout happens.
      const proposedDiscountPct = 20; // agent's "generous" instinct, deliberately above policy to demo escalation
      const decision = guardrails.evaluate({
        type: 'APPLY_DISCOUNT',
        amount: agent.cartTotal(session.cart) * (1 - proposedDiscountPct / 100) || 1,
        discount_pct: proposedDiscountPct,
        reason: 'Buyer asked for a lower price mid-conversation.'
      });
      audit.log({ type: 'DISCOUNT_PROPOSED', sessionId, decision: decision.decision, rule: decision.rule, explanation: decision.explanation });

      if (decision.decision === 'ESCALATE') {
        reply = `I can't apply a discount that large on my own — it needs merchant sign-off (policy cap is ${guardrails.maxDiscountPct}%). I can offer up to ${guardrails.maxDiscountPct}% right now, or flag this for the merchant to review. Want the ${guardrails.maxDiscountPct}% instead?`;
      } else {
        reply = `Sure — I can apply a ${proposedDiscountPct}% discount, within policy.`;
      }
      break;
    }

    case 'CHECKOUT': {
      if (!session.cart.length) {
        reply = 'Your cart is empty — add something first.';
        break;
      }
      reply = 'Say "confirm checkout" and I\'ll generate a secure Razorpay payment link, or ask me to remove something first.';
      extras.readyForCheckout = true;
      extras.total = agent.cartTotal(session.cart);
      break;
    }

    default:
      reply = `I didn't catch that. You can ask to see the catalog, add an item, view your cart, or checkout.`;
  }

  res.json({ reply, intent: parsed.intent, ...extras });
});

// ---------------------------------------------------------------------------
// 3. THE ACTUAL MONEY ACTION — bounded, gated, audited, Razorpay test-mode
// ---------------------------------------------------------------------------
app.post('/api/checkout', async (req, res) => {
  const { sessionId, discountPct = 0 } = req.body;
  const session = getSession(sessionId);

  if (!session.cart.length) {
    return res.status(400).json({ error: 'Cart is empty.' });
  }

  const rawTotal = agent.cartTotal(session.cart);
  const finalAmount = Math.round(rawTotal * (1 - discountPct / 100));

  const proposal = {
    type: 'CREATE_ORDER',
    amount: finalAmount,
    discount_pct: discountPct,
    reason: `Checkout for ${session.cart.length} line item(s), buyer-confirmed.`
  };

  const decision = guardrails.evaluate(proposal);
  const decisionRecord = audit.log({
    type: 'CHECKOUT_DECISION',
    sessionId,
    proposal,
    decision: decision.decision,
    rule: decision.rule,
    explanation: decision.explanation
  });

  if (decision.decision !== 'APPROVE') {
    // Bounded & gated: the agent stops here. No Razorpay call is made.
    return res.status(202).json({
      status: decision.decision, // ESCALATE or REJECT
      explanation: decision.explanation,
      auditEventId: decisionRecord.id
    });
  }

  // Approved — attempt the real (test-mode) Razorpay call, with graceful fallback.
  try {
    const outcome = await rzp.createOrderWithFallback({
      amount: finalAmount,
      currency: catalogData.merchant.currency,
      receipt: `receipt_${sessionId}_${Date.now()}`,
      notes: { sessionId, items: JSON.stringify(session.cart) }
    });

    if (outcome.degraded) {
      audit.log({
        type: 'PAYMENT_METHOD_FAILED',
        sessionId,
        error: outcome.originalError,
        explanation: `Primary order-creation call to Razorpay failed ("${outcome.originalError}"). Agent did not retry blindly — it fell back to a payment-link flow instead.`
      });
      audit.log({
        type: 'PAYMENT_METHOD_FALLBACK_SUCCEEDED',
        sessionId,
        method: outcome.method,
        resultId: outcome.result.id,
        explanation: `Fallback payment link created successfully (${outcome.result.id}). Buyer can still complete payment; no money was lost or duplicated.`
      });
    } else {
      audit.log({
        type: 'ORDER_CREATED',
        sessionId,
        orderId: outcome.result.id,
        amount: finalAmount,
        explanation: `Razorpay ${rzp.USE_REAL ? 'test-mode' : 'mock'} order ${outcome.result.id} created for ₹${finalAmount}.`
      });
    }

    session.cart = []; // clear cart after successful checkout hand-off
    res.json({
      status: 'APPROVED',
      degraded: outcome.degraded,
      method: outcome.method,
      amount: finalAmount,
      razorpay: outcome.result,
      explanation: decision.explanation
    });
  } catch (err) {
    // Should be rare — createOrderWithFallback already tries the fallback.
    // This catches a total failure of both paths.
    audit.log({
      type: 'CHECKOUT_HARD_FAILURE',
      sessionId,
      error: err.message,
      explanation: `Both order creation and the payment-link fallback failed. No charge was made. Buyer should be told to retry.`
    });
    res.status(502).json({ status: 'FAILED', explanation: 'Payment could not be initiated right now. Please try again in a moment.' });
  }
});

// ---------------------------------------------------------------------------
// 4. AUDIT TRAIL — every money action, explainable
// ---------------------------------------------------------------------------
app.get('/api/audit', (req, res) => {
  res.json(audit.all());
});

app.get('/api/policy', (req, res) => {
  res.json({
    maxAutonomousOrderValue: guardrails.maxOrderValue,
    maxAutonomousDiscountPct: guardrails.maxDiscountPct,
    razorpayMode: rzp.USE_REAL ? 'live-test-mode-keys' : 'mock (no keys configured)'
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Agentic Commerce Copilot running on http://localhost:${PORT}`);
  console.log(`Razorpay mode: ${rzp.USE_REAL ? 'REAL test-mode keys detected' : 'MOCK (set RAZORPAY_KEY_ID/SECRET in .env to go live)'}`);
});
