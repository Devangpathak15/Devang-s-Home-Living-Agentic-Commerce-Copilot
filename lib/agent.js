// agent.js
// Small, deterministic, explainable "agent" — no external LLM dependency,
// so the whole thing runs standalone offline. Every decision is logged with
// a plain-English reason by the caller (server.js).

const catalog = require('../data/catalog.json');

function findProduct(text) {
  const t = text.toLowerCase();
  const bySku = catalog.products.find(p => t.includes(p.sku.toLowerCase()));
  if (bySku) return bySku;
  return catalog.products.find(p =>
    p.name.toLowerCase().split(' ').some(w => w.length > 3 && t.includes(w))
  );
}

function parseIntent(message) {
  const t = message.toLowerCase().trim();

  if (/^(hi|hello|hey)\b/.test(t)) return { intent: 'GREET' };
  if (t.includes('catalog') || t.includes('what do you sell') || t.includes('what do you have')) {
    return { intent: 'BROWSE' };
  }
  if (t.includes('checkout') || t.includes('pay now') || t.includes('place order') || t.includes('buy it')) {
    return { intent: 'CHECKOUT' };
  }
  if (t.includes('discount') || t.includes('coupon') || t.includes('cheaper') || t.includes('lower the price')) {
    return { intent: 'REQUEST_DISCOUNT' };
  }
  if (t.includes('cart') || t.includes('my order')) {
    return { intent: 'VIEW_CART' };
  }
  const product = findProduct(t);
  if (product && (t.includes('add') || t.includes('want') || t.includes('buy') || t.includes("i'll take") || t.includes('get me'))) {
    return { intent: 'ADD_TO_CART', product };
  }
  if (product) {
    return { intent: 'PRODUCT_INFO', product };
  }
  return { intent: 'UNKNOWN' };
}

// Bounded: never suggest more than 2 cross-sell items in one turn.
function upsellFor(cart) {
  const suggestions = [];
  for (const item of cart) {
    const product = catalog.products.find(p => p.sku === item.sku);
    if (!product) continue;
    for (const csSku of product.cross_sell_skus) {
      if (cart.some(c => c.sku === csSku)) continue;
      const csProduct = catalog.products.find(p => p.sku === csSku);
      if (csProduct && !suggestions.find(s => s.sku === csSku)) suggestions.push(csProduct);
    }
  }
  return suggestions.slice(0, 2);
}

function cartTotal(cart) {
  return cart.reduce((sum, item) => {
    const p = catalog.products.find(pp => pp.sku === item.sku);
    return sum + (p ? p.price * item.qty : 0);
  }, 0);
}

function renderCatalog() {
  return catalog.products
    .map(p => `• ${p.name} — ₹${p.price} (${p.sku})${p.stock < 20 ? ' — low stock' : ''}`)
    .join('\n');
}

module.exports = { parseIntent, findProduct, upsellFor, cartTotal, renderCatalog, catalog };
