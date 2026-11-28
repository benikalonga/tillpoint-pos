import { z } from 'zod';
import { applyBps, roundHalfEven } from './money';
import { codeSchema, idSchema } from './sync';

export interface Product {
  sku: string;
  barcode?: string | null;
  name: string;
  /** Shelf price in minor units (tax-inclusive when the store prices inclusive). */
  price: number;
  taxClass: string;
  category: string;
  active: boolean;
}

export type Promotion =
  | { code: string; kind: 'PERCENT_OFF_SKU'; sku: string; bps: number }
  | { code: string; kind: 'BUY_X_GET_Y'; sku: string; buy: number; free: number }
  | { code: string; kind: 'CART_PERCENT_OVER'; threshold: number; bps: number };

export type TaxMode = 'INCLUSIVE' | 'EXCLUSIVE';

export interface CartLine {
  sku: string;
  qty: number;
}

export interface PricedLine {
  sku: string;
  name: string;
  qty: number;
  unitPrice: number;
  gross: number;
  discount: number;
  net: number;
  tax: number;
  taxClass: string;
  promoCodes: string[];
}

export interface PricedCart {
  lines: PricedLine[];
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}

/** Tax contained in a tax-inclusive amount. */
export function inclusiveTax(amount: number, bps: number): number {
  return amount - roundHalfEven((amount * 10_000) / (10_000 + bps));
}

/**
 * Deterministic cart pricing shared by the till (offline) and the server
 * (audit). Order: line promotions → cart promotion (allocated pro rata) → tax.
 */
export function priceCart(cart: CartLine[], catalog: Map<string, Product>, promos: Promotion[], taxRates: Record<string, number>, mode: TaxMode): PricedCart {
  const merged = new Map<string, number>();
  for (const l of cart) merged.set(l.sku, (merged.get(l.sku) ?? 0) + l.qty);

  const lines: PricedLine[] = [...merged.entries()].map(([sku, qty]) => {
    const p = catalog.get(sku);
    if (!p || !p.active) throw new RangeError(`Unknown or inactive product ${sku}`);
    const gross = p.price * qty;
    let discount = 0;
    const promoCodes: string[] = [];
    for (const promo of promos) {
      if (promo.kind === 'PERCENT_OFF_SKU' && promo.sku === sku) {
        discount += applyBps(gross, promo.bps);
        promoCodes.push(promo.code);
      }
      if (promo.kind === 'BUY_X_GET_Y' && promo.sku === sku) {
        const freeUnits = Math.floor(qty / (promo.buy + promo.free)) * promo.free;
        if (freeUnits) {
          discount += freeUnits * p.price;
          promoCodes.push(promo.code);
        }
      }
    }
    discount = Math.min(discount, gross);
    return { sku, name: p.name, qty, unitPrice: p.price, gross, discount, net: gross - discount, tax: 0, taxClass: p.taxClass, promoCodes };
  });

  const afterLine = lines.reduce((a, l) => a + l.net, 0);
  const cartPromo = promos.filter((p): p is Extract<Promotion, { kind: 'CART_PERCENT_OVER' }> => p.kind === 'CART_PERCENT_OVER' && afterLine >= p.threshold).sort((a, b) => b.bps - a.bps)[0];
  if (cartPromo && afterLine > 0) {
    let remaining = applyBps(afterLine, cartPromo.bps);
    lines.forEach((l, i) => {
      const share = i === lines.length - 1 ? remaining : Math.floor((applyBps(afterLine, cartPromo.bps) * l.net) / afterLine);
      const take = Math.min(share, l.net, remaining);
      l.discount += take;
      l.net -= take;
      remaining -= take;
      if (take) l.promoCodes.push(cartPromo.code);
    });
  }

  for (const l of lines) {
    const bps = taxRates[l.taxClass] ?? 0;
    l.tax = mode === 'INCLUSIVE' ? inclusiveTax(l.net, bps) : applyBps(l.net, bps);
  }
  const subtotal = lines.reduce((a, l) => a + l.gross, 0);
  const discount = lines.reduce((a, l) => a + l.discount, 0);
  const tax = lines.reduce((a, l) => a + l.tax, 0);
  const net = lines.reduce((a, l) => a + l.net, 0);
  return { lines, subtotal, discount, tax, total: mode === 'INCLUSIVE' ? net : net + tax };
}

export const TENDERS = ['CASH', 'CARD', 'MOBILE_MONEY'] as const;
export type Tender = (typeof TENDERS)[number];

/** Change is only ever given from cash; non-cash tenders may not exceed the total. */
export function settle(total: number, payments: Array<{ method: Tender; amount: number }>): { paid: number; change: number; error: string | null } {
  const paid = payments.reduce((a, p) => a + p.amount, 0);
  const nonCash = payments.filter((p) => p.method !== 'CASH').reduce((a, p) => a + p.amount, 0);
  if (nonCash > total) return { paid, change: 0, error: 'Card / mobile money cannot exceed the amount due' };
  if (paid < total) return { paid, change: 0, error: `Short by ${total - paid}` };
  return { paid, change: paid - total, error: null };
}

export function receiptNo(registerCode: string, seq: number): string {
  return `${registerCode}-${String(seq).padStart(6, '0')}`;
}

/** Expected drawer cash = float + cash taken - change given - cash refunds. */
export function expectedCash(openingFloat: number, sales: Array<{ cashIn: number; change: number }>, cashRefunds: number): number {
  return openingFloat + sales.reduce((a, s) => a + s.cashIn - s.change, 0) - cashRefunds;
}

const ts = z.string().datetime();
const payment = z.object({ method: z.enum(TENDERS), amount: z.number().int().positive(), reference: z.string().regex(/^[A-Z0-9-]{0,32}$/).optional() });

export const shiftOpenSchema = z.object({ id: idSchema, registerCode: codeSchema, openingFloat: z.number().int().nonnegative(), openedAt: ts });
export const saleCompleteSchema = z.object({
  id: idSchema,
  shiftId: idSchema,
  receiptNo: z.string().regex(/^[A-Z0-9_-]+-\d{6}$/),
  lines: z.array(z.object({ sku: z.string().min(1), qty: z.number().int().positive().max(9999) })).min(1).max(300),
  payments: z.array(payment).min(1).max(5),
  clientTotal: z.number().int().nonnegative(),
  completedAt: ts,
});
export const refundSchema = z.object({
  id: idSchema,
  saleId: idSchema,
  shiftId: idSchema,
  lines: z.array(z.object({ sku: z.string().min(1), qty: z.number().int().positive() })).min(1),
  reason: z.enum(['DEFECTIVE', 'WRONG_ITEM', 'CUSTOMER_CHANGED_MIND', 'PRICE_ERROR']),
  at: ts,
});
export const shiftCloseSchema = z.object({ shiftId: idSchema, countedCash: z.number().int().nonnegative(), closedAt: ts });
