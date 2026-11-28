import { describe, expect, it } from 'vitest';
import { expectedCash, inclusiveTax, priceCart, receiptNo, settle, type Product, type Promotion } from './pos';

const catalog = new Map<string, Product>([
  ['MILK-1L', { sku: 'MILK-1L', name: 'Milk 1L', price: 250, taxClass: 'REDUCED', category: 'DAIRY', active: true }],
  ['SOAP', { sku: 'SOAP', name: 'Soap bar', price: 100, taxClass: 'STANDARD', category: 'HYGIENE', active: true }],
  ['RICE-5KG', { sku: 'RICE-5KG', name: 'Rice 5kg', price: 1200, taxClass: 'EXEMPT', category: 'GROCERY', active: true }],
]);
const rates = { STANDARD: 1600, REDUCED: 800, EXEMPT: 0 };

describe('priceCart', () => {
  it('prices without promotions (tax inclusive)', () => {
    const c = priceCart([{ sku: 'SOAP', qty: 2 }, { sku: 'SOAP', qty: 1 }], catalog, [], rates, 'INCLUSIVE');
    expect(c.lines).toHaveLength(1);
    expect(c.total).toBe(300);
    expect(c.tax).toBe(inclusiveTax(300, 1600));
    expect(c.tax).toBe(41);
  });

  it('applies buy-x-get-y and cart promotions', () => {
    const promos: Promotion[] = [
      { code: 'SOAP3FOR2', kind: 'BUY_X_GET_Y', sku: 'SOAP', buy: 2, free: 1 },
      { code: 'BIGBASKET', kind: 'CART_PERCENT_OVER', threshold: 1000, bps: 500 },
    ];
    const c = priceCart([{ sku: 'SOAP', qty: 3 }, { sku: 'RICE-5KG', qty: 1 }], catalog, promos, rates, 'INCLUSIVE');
    const soap = c.lines.find((l) => l.sku === 'SOAP')!;
    expect(soap.promoCodes).toContain('SOAP3FOR2');
    // 300 + 1200 - 100 free soap = 1400; 5 % cart discount = 70
    expect(c.discount).toBe(100 + 70);
    expect(c.total).toBe(1330);
  });

  it('adds tax on top in exclusive mode', () => {
    const c = priceCart([{ sku: 'SOAP', qty: 1 }], catalog, [], rates, 'EXCLUSIVE');
    expect(c.total).toBe(116);
  });

  it('rejects unknown products', () => {
    expect(() => priceCart([{ sku: 'NOPE', qty: 1 }], catalog, [], rates, 'INCLUSIVE')).toThrow();
  });
});

describe('settle & shift', () => {
  it('gives change only from cash', () => {
    expect(settle(1330, [{ method: 'CASH', amount: 2000 }])).toEqual({ paid: 2000, change: 670, error: null });
    expect(settle(1330, [{ method: 'CARD', amount: 1500 }]).error).toMatch(/cannot exceed/);
    expect(settle(1330, [{ method: 'CARD', amount: 1000 }, { method: 'CASH', amount: 500 }]).change).toBe(170);
    expect(settle(1330, [{ method: 'CASH', amount: 1000 }]).error).toMatch(/Short/);
  });
  it('computes expected drawer cash and receipt numbers', () => {
    expect(expectedCash(5000, [{ cashIn: 2000, change: 670 }, { cashIn: 500, change: 170 }], 100)).toBe(6560);
    expect(receiptNo('REG01', 42)).toBe('REG01-000042');
  });
});
