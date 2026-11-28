import { emit } from '../sync/engine';
import { loadPricing } from '../domain/pos';
import { pool, withTx } from './pool';

/** Illustrative store, catalog and promotions (tax rates are examples, not legal advice). */
async function main(): Promise<void> {
  await withTx(async (conn) => {
    for (const [code, label] of [['STORE_01', 'STORE_LABEL_01'], ['STORE_02', 'STORE_LABEL_02']]) {
      await conn.query('INSERT IGNORE INTO stores VALUES (?, ?, ?, ?)', [code, label, 'USD', 'INCLUSIVE']);
      await emit(conn, [{ entity: 'store', id: code!, scope: code, data: { id: code, code, label, currency: 'USD', taxMode: 'INCLUSIVE' } }]);
      for (const n of [1, 2]) {
        const reg = `${code!.replace('STORE_', 'S')}R${n}`;
        await conn.query('INSERT IGNORE INTO registers VALUES (?, ?)', [reg, code]);
        await emit(conn, [{ entity: 'register', id: reg, scope: code, data: { id: reg, code: reg, storeCode: code } }]);
      }
    }
    for (const [cls, bps] of [['STANDARD', 1600], ['REDUCED', 800], ['EXEMPT', 0]] as const) await conn.query('INSERT IGNORE INTO tax_rates VALUES (?, ?)', [cls, bps]);
    const products = [
      ['RICE-5KG', '2000000000011', 'Rice 5kg', 1200, 'EXEMPT', 'GROCERY'],
      ['FLOUR-2KG', '2000000000028', 'Maize flour 2kg', 450, 'EXEMPT', 'GROCERY'],
      ['OIL-1L', '2000000000035', 'Cooking oil 1L', 380, 'REDUCED', 'GROCERY'],
      ['MILK-1L', '2000000000042', 'UHT milk 1L', 250, 'REDUCED', 'DAIRY'],
      ['SOAP', '2000000000059', 'Soap bar', 100, 'STANDARD', 'HYGIENE'],
      ['TOOTHPASTE', '2000000000066', 'Toothpaste 100ml', 320, 'STANDARD', 'HYGIENE'],
      ['WATER-1.5L', '2000000000073', 'Water 1.5L', 90, 'REDUCED', 'DRINKS'],
      ['SODA-33CL', '2000000000080', 'Soda can 33cl', 120, 'STANDARD', 'DRINKS'],
      ['BATTERY-AA', '2000000000097', 'AA batteries x4', 560, 'STANDARD', 'HOUSEHOLD'],
      ['CANDLE', '2000000000103', 'Candle pack', 210, 'STANDARD', 'HOUSEHOLD'],
    ] as const;
    for (const [sku, barcode, name, price, tax, cat] of products) await conn.query('INSERT IGNORE INTO products (sku, barcode, name, price, tax_class, category) VALUES (?, ?, ?, ?, ?, ?)', [sku, barcode, name, price, tax, cat]);
    const promos = [
      { code: 'SOAP3FOR2', kind: 'BUY_X_GET_Y', sku: 'SOAP', buy: 2, free: 1 },
      { code: 'MILK10', kind: 'PERCENT_OFF_SKU', sku: 'MILK-1L', bps: 1000 },
      { code: 'BASKET5', kind: 'CART_PERCENT_OVER', threshold: 5000, bps: 500 },
    ];
    for (const p of promos) await conn.query('INSERT IGNORE INTO promotions VALUES (?, ?, ?, ?)', [p.code, JSON.stringify(p), '2026-01-01', '2026-12-31']);
    const pricing = await loadPricing(conn, new Date().toISOString().slice(0, 10));
    await emit(conn, [{ entity: 'pricebook', id: 'CURRENT', data: { id: 'CURRENT', products: pricing.products, promotions: pricing.promos, taxRates: pricing.taxRates } }]);
  });
  console.log('Seed complete.');
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
