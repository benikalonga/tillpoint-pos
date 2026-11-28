import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { formatMinor, fromMinor, priceCart, receiptNo, settle, toMinor, TENDERS, type CartLine, type Tender } from '@tillpoint/shared';
import { Card, Empty } from '../components/ui';
import { db, nextReceiptSeq, type Sale } from '../db/local';
import { useTill } from '../hooks/useTill';
import { syncManager } from '../sync/manager';

export function Sell() {
  const { shift, pricebook, currency, taxMode, register } = useTill();
  const [cart, setCart] = useState<CartLine[]>([]);
  const [scan, setScan] = useState('');
  const [category, setCategory] = useState('ALL');
  const [paying, setPaying] = useState(false);
  const [tenders, setTenders] = useState<Array<{ method: Tender; amount: string }>>([{ method: 'CASH', amount: '' }]);
  const [last, setLast] = useState<{ receipt: string; change: number } | null>(null);

  const catalog = useMemo(() => new Map((pricebook?.products ?? []).map((p) => [p.sku, p])), [pricebook]);
  const categories = ['ALL', ...new Set(pricebook?.products.map((p) => p.category))];
  let priced = null;
  try {
    priced = cart.length && pricebook ? priceCart(cart, catalog, pricebook.promotions, pricebook.taxRates, taxMode) : null;
  } catch { /* unknown sku */ }
  const fmt = (n: number) => formatMinor(n, currency);
  const payments = tenders.map((t) => { try { return { method: t.method, amount: t.amount ? toMinor(t.amount, currency) : 0 }; } catch { return { method: t.method, amount: 0 }; } }).filter((p) => p.amount > 0);
  const settlement = priced ? settle(priced.total, payments) : null;

  if (!shift) return <Card><Empty>No open shift on register {register || '(none selected)'}. <Link to="/shift">Open a shift</Link> to start selling.</Empty></Card>;

  const add = (sku: string) => setCart((c) => {
    const i = c.findIndex((l) => l.sku === sku);
    return i >= 0 ? c.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l)) : [...c, { sku, qty: 1 }];
  });
  const onScan = (e: FormEvent) => {
    e.preventDefault();
    const p = pricebook?.products.find((x) => x.barcode === scan || x.sku === scan.toUpperCase());
    if (p) add(p.sku);
    setScan('');
  };

  const complete = async () => {
    if (!priced || !settlement || settlement.error) return;
    const seq = await nextReceiptSeq(shift.registerCode);
    const receipt = receiptNo(shift.registerCode, seq);
    const id = crypto.randomUUID();
    const completedAt = new Date().toISOString();
    const cashIn = payments.filter((p) => p.method === 'CASH').reduce((a, p) => a + p.amount, 0);
    const row: Sale = { id, receiptNo: receipt, shiftId: shift.id, storeCode: shift.storeCode, subtotal: priced.subtotal, discount: priced.discount, tax: priced.tax, total: priced.total, cashIn, change: settlement.change, completedAt, lines: priced.lines, payments, _pending: 1 };
    await db.transaction('rw', db.sales, db.outbox, async () => {
      await db.sales.put(row);
      await syncManager.enqueue('sale', 'complete', { id, shiftId: shift.id, receiptNo: receipt, lines: cart, payments, clientTotal: priced.total, completedAt }, { table: 'sales', id });
    });
    setLast({ receipt, change: settlement.change });
    setCart([]);
    setTenders([{ method: 'CASH', amount: '' }]);
    setPaying(false);
  };

  return (
    <>
      {last && <Card><p><strong>{last.receipt}</strong> saved. Change due: <strong>{fmt(last.change)}</strong></p></Card>}
      <Card title={`Cart · ${shift.registerCode}`} actions={cart.length ? <button className="danger" onClick={() => setCart([])}>Clear</button> : undefined}>
        <form onSubmit={onScan}><input placeholder="Scan barcode or type SKU" value={scan} onChange={(e) => setScan(e.target.value)} autoFocus /></form>
        {!priced && <Empty>Scan or tap products to start a sale.</Empty>}
        {priced && (
          <table>
            <tbody>
              {priced.lines.map((l) => (
                <tr key={l.sku}>
                  <td>{l.name}{l.promoCodes.length > 0 && <span className="tag tag-ok"> {l.promoCodes.join(', ')}</span>}</td>
                  <td className="num">
                    <button onClick={() => setCart(cart.map((c) => (c.sku === l.sku ? { ...c, qty: c.qty - 1 } : c)).filter((c) => c.qty > 0))}>−</button> {l.qty} <button onClick={() => add(l.sku)}>+</button>
                  </td>
                  <td className="num">{fmt(l.net)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              {priced.discount > 0 && <tr><td colSpan={2}>Discounts</td><td className="num">-{fmt(priced.discount)}</td></tr>}
              <tr><td colSpan={2}>Tax {taxMode === 'INCLUSIVE' ? '(incl.)' : ''}</td><td className="num">{fmt(priced.tax)}</td></tr>
              <tr><td colSpan={2}>Total</td><td className="num">{fmt(priced.total)}</td></tr>
            </tfoot>
          </table>
        )}
        {priced && !paying && <button className="primary" style={{ width: '100%', marginTop: '0.5rem' }} onClick={() => (setPaying(true), setTenders([{ method: 'CASH', amount: fromMinor(priced.total, currency) }]))}>Pay {fmt(priced.total)}</button>}
        {priced && paying && (
          <div className="form" style={{ marginTop: '0.75rem' }}>
            {tenders.map((t, i) => (
              <div className="row" key={i}>
                <select value={t.method} onChange={(e) => setTenders(tenders.map((x, j) => (i === j ? { ...x, method: e.target.value as Tender } : x)))} style={{ flex: 1 }}>
                  {TENDERS.map((m) => <option key={m}>{m}</option>)}
                </select>
                <input inputMode="decimal" value={t.amount} onChange={(e) => setTenders(tenders.map((x, j) => (i === j ? { ...x, amount: e.target.value } : x)))} style={{ flex: 1 }} />
              </div>
            ))}
            <div className="row">
              <button type="button" onClick={() => setTenders([...tenders, { method: 'CARD', amount: '' }])}>Split tender</button>
              <span className={settlement?.error ? 'error' : 'muted'}>{settlement?.error ?? `Change: ${fmt(settlement?.change ?? 0)}`}</span>
            </div>
            <div className="row">
              <button onClick={() => setPaying(false)} style={{ flex: 1 }}>Back</button>
              <button className="primary" style={{ flex: 2 }} disabled={!!settlement?.error} onClick={() => void complete()}>Complete sale</button>
            </div>
          </div>
        )}
      </Card>
      <Card actions={<select value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: 'auto' }}>{categories.map((c) => <option key={c}>{c}</option>)}</select>}>
        <div className="grid">
          {pricebook?.products.filter((p) => p.active && (category === 'ALL' || p.category === category)).map((p) => (
            <button key={p.sku} onClick={() => add(p.sku)} style={{ minHeight: 72, textAlign: 'left' }}>
              <strong>{p.name}</strong><br /><span className="muted">{fmt(p.price)}</span>
            </button>
          ))}
        </div>
      </Card>
    </>
  );
}
