// razorpay-client.js
// Wraps the real Razorpay Node SDK (test mode) when keys are configured.
// Falls back to a deterministic mock so the whole flow is runnable/demoable
// without live credentials. Set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET to go live
// (test-mode keys, "rzp_test_...") — no other code changes needed.

const USE_REAL = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

let razorpayInstance = null;
if (USE_REAL) {
  const Razorpay = require('razorpay');
  razorpayInstance = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET
  });
}

// Simulate an occasional transient failure so the "one failure handled
// gracefully" path is demoable even without live credentials.
// FORCE_FAIL_ONCE=1 guarantees it on the very next call; otherwise ~1-in-8, once per process.
let hasFailedOnce = false;
function shouldSimulateFailure() {
  if (hasFailedOnce) return false;
  if (process.env.FORCE_FAIL_ONCE === '1') { hasFailedOnce = true; return true; }
  if (Math.random() < 0.12) { hasFailedOnce = true; return true; }
  return false;
}

async function createOrder({ amount, currency = 'INR', receipt, notes }) {
  if (USE_REAL) {
    return razorpayInstance.orders.create({
      amount: Math.round(amount * 100), // paise
      currency,
      receipt,
      notes
    });
  }
  if (shouldSimulateFailure()) {
    const err = new Error('Razorpay API timeout (simulated, test-mode demo)');
    err.code = 'GATEWAY_TIMEOUT';
    throw err;
  }
  await new Promise(r => setTimeout(r, 250));
  return {
    id: 'order_MOCK' + Math.random().toString(36).slice(2, 12).toUpperCase(),
    amount: Math.round(amount * 100),
    currency,
    receipt,
    status: 'created',
    notes,
    mock: true
  };
}

async function createPaymentLink({ amount, currency = 'INR', description, notes }) {
  if (USE_REAL) {
    return razorpayInstance.paymentLink.create({
      amount: Math.round(amount * 100),
      currency,
      description,
      notify: { sms: false, email: false },
      notes
    });
  }
  await new Promise(r => setTimeout(r, 200));
  const id = 'plink_MOCK' + Math.random().toString(36).slice(2, 12).toUpperCase();
  return {
    id,
    short_url: `https://rzp.io/test/${id}`,
    amount: Math.round(amount * 100),
    currency,
    description,
    status: 'created',
    mock: true
  };
}

/**
 * Try to create an order; on failure, fall back to a payment link (a
 * different Razorpay code path) instead of failing the whole checkout.
 * This is the "one failure handled gracefully" path — the caller logs
 * both the failure and the recovery distinctly to the audit trail.
 */
async function createOrderWithFallback(params) {
  try {
    const order = await createOrder(params);
    return { method: 'order', result: order, degraded: false };
  } catch (err) {
    const link = await createPaymentLink({
      amount: params.amount,
      currency: params.currency,
      description: `Fallback payment link (order creation failed: ${err.message})`,
      notes: params.notes
    });
    return { method: 'payment_link_fallback', result: link, degraded: true, originalError: err.message };
  }
}

module.exports = { createOrder, createPaymentLink, createOrderWithFallback, USE_REAL };
