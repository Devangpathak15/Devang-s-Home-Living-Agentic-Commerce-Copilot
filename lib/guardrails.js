// guardrails.js
// Every money action the agent wants to take is passed through here FIRST.
// Nothing touches Razorpay until it is explicitly APPROVED (ESCALATE / REJECT stop the flow).

const catalog = require('../data/catalog.json');
const maxOrderValue = catalog.merchant.policies.max_autonomous_order_value;
const maxDiscountPct = catalog.merchant.policies.max_autonomous_discount_pct;

/**
 * action = { type, amount, discount_pct, reason }
 * returns { decision: 'APPROVE'|'ESCALATE'|'REJECT', rule, explanation }
 */
function evaluate(action) {
  const { amount, discount_pct = 0, reason = '' } = action;

  if (typeof amount !== 'number' || !isFinite(amount) || amount <= 0) {
    return {
      decision: 'REJECT',
      rule: 'INVALID_AMOUNT',
      explanation: `Rejected: amount (${amount}) is not a valid positive number.`
    };
  }

  if (discount_pct > maxDiscountPct) {
    return {
      decision: 'ESCALATE',
      rule: 'DISCOUNT_ABOVE_POLICY',
      explanation: `Discount of ${discount_pct}% exceeds the autonomous cap of ${maxDiscountPct}%. ` +
        `Reason given: "${reason}". Needs merchant approval before proceeding.`
    };
  }

  if (amount > maxOrderValue) {
    return {
      decision: 'ESCALATE',
      rule: 'ORDER_VALUE_ABOVE_POLICY',
      explanation: `Order value ₹${amount} exceeds the autonomous cap of ₹${maxOrderValue}. ` +
        `The agent cannot self-approve this; a human must confirm before payment is initiated.`
    };
  }

  return {
    decision: 'APPROVE',
    rule: 'WITHIN_POLICY',
    explanation: `Approved: ₹${amount} (discount ${discount_pct}%) is within autonomous limits ` +
      `(max order ₹${maxOrderValue}, max discount ${maxDiscountPct}%). Reason: "${reason}".`
  };
}

module.exports = { evaluate, maxOrderValue, maxDiscountPct };
