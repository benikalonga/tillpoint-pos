import {
  expectedCash,
  priceCart,
  refundSchema,
  saleCompleteSchema,
  settle,
  shiftCloseSchema,
  shiftOpenSchema,
  type Product,
  type Promotion,
  type TaxMode,
} from '@tillpoint/shared';
import { parseJson, type Conn } from '../db/pool';
import { ConflictError, DomainError, NotFoundError, invariant } from '../errors';
import type { RequestContext } from '../http/context';
import type { Change, CommandRegistry } from '../sync/engine';

const ts = (iso: string) => iso.slice(0, 23).replace('T', ' ');

function role(ctx: RequestContext, ...roles: string[]) {
  if (!roles.some((r) => ctx.roles.includes(r))) throw new DomainError(`Requires role ${roles.join(' or ')}`, 'FORBIDDEN');
}

export async function loadPricing(conn: Conn, onDate: string) {
  const products: Product[] = (await conn.query('SELECT * FROM products')).map((p: any) => ({
    sku: p.sku, barcode: p.barcode, name: p.name, price: p.price, taxClass: p.tax_class, category: p.category, active: !!p.active,
  }));
  const promos: Promotion[] = (await conn.query('SELECT definition FROM promotions WHERE ? BETWEEN valid_from AND valid_to', [onDate])).map((r: any) => parseJson<Promotion>(r.definition));
  const taxRates: Record<string, number> = Object.fromEntries((await conn.query('SELECT tax_class, rate_bps FROM tax_rates')).map((r: any) => [r.tax_class, r.rate_bps]));
  return { catalog: new Map(products.map((p) => [p.sku, p])), products, promos, taxRates };
}

async function shiftChange(conn: Conn, id: string): Promise<Change> {
  const [s] = await conn.query('SELECT * FROM shifts WHERE id = ?', [id]);
  return {
    entity: 'shift',
    id,
    scope: s.store_code,
    data: { id, registerCode: s.register_code, storeCode: s.store_code, cashierId: s.cashier_id, openingFloat: s.opening_float, openedAt: s.opened_at, closedAt: s.closed_at, expectedCash: s.expected_cash, countedCash: s.counted_cash, variance: s.variance, status: s.closed_at ? 'CLOSED' : 'OPEN' },
  };
}

async function saleChange(conn: Conn, id: string): Promise<Change> {
  const [s] = await conn.query('SELECT * FROM sales WHERE id = ?', [id]);
  const lines = await conn.query('SELECT * FROM sale_lines WHERE sale_id = ?', [id]);
  const payments = await conn.query('SELECT method, amount, reference FROM sale_payments WHERE sale_id = ? ORDER BY seq', [id]);
  return {
    entity: 'sale',
    id,
    scope: s.store_code,
    data: {
      id, receiptNo: s.receipt_no, shiftId: s.shift_id, storeCode: s.store_code, subtotal: s.subtotal, discount: s.discount, tax: s.tax, total: s.total,
      cashIn: s.cash_in, change: s.change_given, priceMismatch: !!s.price_mismatch, completedAt: s.completed_at,
      lines: lines.map((l: any) => ({ sku: l.sku, qty: l.qty, unitPrice: l.unit_price, gross: l.gross, discount: l.discount, net: l.net, tax: l.tax, taxClass: l.tax_class, promoCodes: parseJson(l.promo_codes), refundedQty: l.refunded_qty })),
      payments,
    },
  };
}

async function lockShift(conn: Conn, id: string, ctx: RequestContext) {
  const [s] = await conn.query('SELECT * FROM shifts WHERE id = ? FOR UPDATE', [id]);
  if (!s) throw new NotFoundError('Shift');
  invariant(ctx.scopes.includes(s.store_code), `Device is not registered for store ${s.store_code}`);
  return s;
}

const open = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  role(ctx, 'CASHIER');
  const o = shiftOpenSchema.parse(data);
  const [reg] = await conn.query('SELECT * FROM registers WHERE code = ?', [o.registerCode]);
  invariant(reg, `Unknown register ${o.registerCode}`);
  invariant(ctx.scopes.includes(reg.store_code), `Register belongs to store ${reg.store_code}`);
  const [already] = await conn.query('SELECT id FROM shifts WHERE register_code = ? AND closed_at IS NULL', [reg.code]);
  if (already) throw new ConflictError(`Register ${reg.code} already has an open shift`, { shiftId: already.id });
  await conn.query('INSERT INTO shifts (id, register_code, store_code, cashier_id, opening_float, opened_at) VALUES (?, ?, ?, ?, ?, ?)', [o.id, reg.code, reg.store_code, ctx.actorId, o.openingFloat, ts(o.openedAt)]);
  return [await shiftChange(conn, o.id)];
};

/**
 * A completed sale is a fact that already happened at the till, so it is
 * never rejected for price drift: the server re-prices it and flags any
 * difference for audit, but keeps what the customer actually paid.
 */
const complete = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  role(ctx, 'CASHIER');
  const s = saleCompleteSchema.parse(data);
  const shift = await lockShift(conn, s.shiftId, ctx);
  invariant(!shift.closed_at || ts(s.completedAt) <= shift.closed_at, 'Sale is later than the shift close');
  invariant(s.receiptNo.startsWith(`${shift.register_code}-`), 'Receipt number does not belong to this register');
  const [dup] = await conn.query('SELECT id FROM sales WHERE receipt_no = ?', [s.receiptNo]);
  if (dup) throw new ConflictError(`Receipt ${s.receiptNo} already recorded`);

  const [store] = await conn.query('SELECT tax_mode FROM stores WHERE code = ?', [shift.store_code]);
  const pricing = await loadPricing(conn, s.completedAt.slice(0, 10));
  let cart;
  try {
    cart = priceCart(s.lines, pricing.catalog, pricing.promos, pricing.taxRates, store.tax_mode as TaxMode);
  } catch (e) {
    throw new DomainError((e as Error).message);
  }
  const mismatch = cart.total !== s.clientTotal;
  const total = s.clientTotal;
  const settlement = settle(total, s.payments);
  if (settlement.error) throw new DomainError(settlement.error);
  const cashIn = s.payments.filter((p) => p.method === 'CASH').reduce((a, p) => a + p.amount, 0);

  await conn.query(
    `INSERT INTO sales (id, receipt_no, shift_id, store_code, subtotal, discount, tax, total, cash_in, change_given, price_mismatch, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [s.id, s.receiptNo, shift.id, shift.store_code, cart.subtotal, cart.discount, cart.tax, total, cashIn, settlement.change, mismatch ? 1 : 0, ts(s.completedAt)],
  );
  for (const l of cart.lines) {
    await conn.query('INSERT INTO sale_lines (sale_id, sku, qty, unit_price, gross, discount, net, tax, tax_class, promo_codes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      s.id, l.sku, l.qty, l.unitPrice, l.gross, l.discount, l.net, l.tax, l.taxClass, JSON.stringify(l.promoCodes),
    ]);
  }
  let seq = 0;
  for (const p of s.payments) await conn.query('INSERT INTO sale_payments VALUES (?, ?, ?, ?, ?)', [s.id, ++seq, p.method, p.amount, p.reference ?? null]);
  return [await saleChange(conn, s.id)];
};

const refund = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  role(ctx, 'SUPERVISOR');
  const r = refundSchema.parse(data);
  const shift = await lockShift(conn, r.shiftId, ctx);
  invariant(!shift.closed_at, 'Refunds must be paid from an open shift');
  const [sale] = await conn.query('SELECT * FROM sales WHERE id = ? FOR UPDATE', [r.saleId]);
  if (!sale) throw new NotFoundError('Sale');
  invariant(sale.store_code === shift.store_code, 'Sale belongs to another store');
  const lines: any[] = await conn.query('SELECT * FROM sale_lines WHERE sale_id = ? FOR UPDATE', [sale.id]);
  let amount = 0;
  for (const rl of r.lines) {
    const l = lines.find((x) => x.sku === rl.sku);
    invariant(l, `${rl.sku} was not on receipt ${sale.receipt_no}`);
    invariant(l.refunded_qty + rl.qty <= l.qty, `Only ${l.qty - l.refunded_qty} × ${rl.sku} left to refund`);
    // Refund the net amount actually paid per unit (after discounts), last unit absorbs rounding.
    const remainingQty = l.qty - l.refunded_qty;
    const alreadyRefunded = Math.floor((l.net * l.refunded_qty) / l.qty);
    amount += rl.qty === remainingQty ? l.net - alreadyRefunded : Math.floor((l.net * rl.qty) / l.qty);
    await conn.query('UPDATE sale_lines SET refunded_qty = refunded_qty + ? WHERE sale_id = ? AND sku = ?', [rl.qty, sale.id, rl.sku]);
  }
  await conn.query('INSERT INTO refunds (id, sale_id, shift_id, amount, refund_lines, reason, approved_by, refunded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    r.id, sale.id, shift.id, amount, JSON.stringify(r.lines), r.reason, ctx.actorId, ts(r.at),
  ]);
  return [await saleChange(conn, sale.id), { entity: 'refund', id: r.id, scope: shift.store_code, data: { ...r, amount, approvedBy: ctx.actorId } }];
};

const close = async (conn: Conn, data: unknown, ctx: RequestContext): Promise<Change[]> => {
  role(ctx, 'CASHIER', 'SUPERVISOR');
  const c = shiftCloseSchema.parse(data);
  const shift = await lockShift(conn, c.shiftId, ctx);
  invariant(!shift.closed_at, 'Shift already closed');
  const sales: any[] = await conn.query('SELECT cash_in, change_given FROM sales WHERE shift_id = ?', [shift.id]);
  const [{ refunds }] = await conn.query('SELECT CAST(COALESCE(SUM(amount), 0) AS SIGNED) AS refunds FROM refunds WHERE shift_id = ?', [shift.id]);
  const expected = expectedCash(shift.opening_float, sales.map((s) => ({ cashIn: s.cash_in, change: s.change_given })), Number(refunds));
  await conn.query('UPDATE shifts SET closed_at = ?, expected_cash = ?, counted_cash = ?, variance = ? WHERE id = ?', [ts(c.closedAt), expected, c.countedCash, c.countedCash - expected, shift.id]);
  return [await shiftChange(conn, shift.id)];
};

export const posCommands: CommandRegistry = {
  'shift.open': open,
  'sale.complete': complete,
  'sale.refund': refund,
  'shift.close': close,
};
