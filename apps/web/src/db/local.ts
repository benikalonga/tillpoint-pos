import type { Table } from 'dexie';
import type { CurrencyCode, PricedLine, Product, Promotion, TaxMode, Tender } from '@tillpoint/shared';
import { BASE_STORES, BaseDb, type Pending } from './base';

export interface Store { id: string; code: string; label: string; currency: CurrencyCode; taxMode: TaxMode }
export interface Register { id: string; code: string; storeCode: string }
export interface PriceBook { id: string; products: Product[]; promotions: Promotion[]; taxRates: Record<string, number> }
export interface Shift extends Pending { id: string; registerCode: string; storeCode: string; cashierId: string; openingFloat: number; openedAt: string; status: 'OPEN' | 'CLOSED'; expectedCash?: number | null; countedCash?: number | null; variance?: number | null }
export interface Sale extends Pending {
  id: string;
  receiptNo: string;
  shiftId: string;
  storeCode: string;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  cashIn: number;
  change: number;
  completedAt: string;
  priceMismatch?: boolean;
  lines: Array<PricedLine | (Omit<PricedLine, 'name'> & { refundedQty: number })>;
  payments: Array<{ method: Tender; amount: number }>;
}

class PosDb extends BaseDb {
  declare stores: Table<Store, string>;
  declare registers: Table<Register, string>;
  declare pricebook: Table<PriceBook, string>;
  declare shifts: Table<Shift, string>;
  declare sales: Table<Sale, string>;
  declare refunds: Table<{ id: string; saleId: string; amount: number }, string>;

  constructor() {
    super('tillpoint');
    this.version(1).stores({
      ...BASE_STORES,
      stores: 'id',
      registers: 'id, storeCode',
      pricebook: 'id',
      shifts: 'id, registerCode, status',
      sales: 'id, shiftId, receiptNo, completedAt',
      refunds: 'id, saleId',
    });
  }
}

export const db = new PosDb();

export const ENTITY_TABLES: Record<string, string> = {
  store: 'stores',
  register: 'registers',
  pricebook: 'pricebook',
  shift: 'shifts',
  sale: 'sales',
  refund: 'refunds',
};

/** Receipt numbers are allocated locally per register so tills never need the server to sell. */
export async function nextReceiptSeq(register: string): Promise<number> {
  return db.transaction('rw', db.meta, db.sales, async () => {
    const key = `seq:${register}`;
    const stored = Number((await db.meta.get(key))?.value ?? 0);
    // Never go below what the server already knows (e.g. after reinstalling the app).
    const known = (await db.sales.where('receiptNo').startsWith(`${register}-`).toArray()).map((s) => Number(s.receiptNo.split('-').pop()));
    const next = Math.max(stored, ...known, 0) + 1;
    await db.meta.put({ key, value: String(next) });
    return next;
  });
}

export async function currentRegister(): Promise<string> {
  return (await db.meta.get('register'))?.value ?? '';
}
