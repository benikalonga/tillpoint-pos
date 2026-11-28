import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { formatMinor } from '@tillpoint/shared';
import { Card, Empty, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { useTill } from '../hooks/useTill';
import { useSession } from '../sync/session';
import { syncManager } from '../sync/manager';

export function Receipts() {
  const { shift, currency } = useTill();
  const { roles } = useSession();
  const sales = useLiveQuery(() => db.sales.orderBy('completedAt').reverse().limit(100).toArray(), [], []);
  const [open, setOpen] = useState<string | null>(null);
  const supervisor = roles.split(',').includes('SUPERVISOR');
  const fmt = (n: number) => formatMinor(n, currency);

  const refund = async (saleId: string, sku: string) => {
    if (!shift) return alert('Open a shift to pay refunds');
    const reason = (prompt('Reason: DEFECTIVE, WRONG_ITEM, CUSTOMER_CHANGED_MIND or PRICE_ERROR', 'DEFECTIVE') ?? '').toUpperCase();
    if (!reason) return;
    await syncManager.enqueue('sale', 'refund', { id: crypto.randomUUID(), saleId, shiftId: shift.id, lines: [{ sku, qty: 1 }], reason, at: new Date().toISOString() });
  };

  return (
    <Card title="Recent receipts">
      {sales.length === 0 && <Empty>No sales yet.</Empty>}
      <ul className="list">
        {sales.map((s) => (
          <li key={s.id} style={{ flexDirection: 'column', alignItems: 'stretch' }} onClick={() => setOpen(open === s.id ? null : s.id)}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span><strong>{s.receiptNo}</strong> <PendingTag pending={s._pending} /> {s.priceMismatch && <span className="tag tag-warn">price audit</span>}</span>
              <strong>{fmt(s.total)}</strong>
            </div>
            <span className="muted">{new Date(s.completedAt).toLocaleString()} · {s.payments.map((p) => p.method).join(' + ')}</span>
            {open === s.id && (
              <table onClick={(e) => e.stopPropagation()}>
                <tbody>
                  {s.lines.map((l) => (
                    <tr key={l.sku}>
                      <td>{'name' in l ? l.name : l.sku}</td><td className="num">{l.qty}{'refundedQty' in l && l.refundedQty ? ` (−${l.refundedQty})` : ''}</td><td className="num">{fmt(l.net)}</td>
                      <td>{supervisor && !s._pending && <button onClick={() => void refund(s.id, l.sku)}>Refund 1</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
