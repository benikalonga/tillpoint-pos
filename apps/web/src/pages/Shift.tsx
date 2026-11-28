import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { expectedCash, formatMinor, toMinor } from '@tillpoint/shared';
import { Card, Field, Stat } from '../components/ui';
import { db } from '../db/local';
import { useTill } from '../hooks/useTill';
import { getSession } from '../sync/session';
import { syncManager } from '../sync/manager';

export function ShiftPage() {
  const { registers, register, shift, currency, storeCode } = useTill();
  const [float, setFloat] = useState('50.00');
  const [counted, setCounted] = useState('');
  const stats = useLiveQuery(async () => {
    if (!shift) return null;
    const sales = await db.sales.where('shiftId').equals(shift.id).toArray();
    return { count: sales.length, total: sales.reduce((a, s) => a + s.total, 0), expected: expectedCash(shift.openingFloat, sales, 0) };
  }, [shift?.id]);
  const fmt = (n: number) => formatMinor(n, currency);

  const pickRegister = (code: string) => void db.meta.put({ key: 'register', value: code });
  const open = async () => {
    const id = crypto.randomUUID();
    const openingFloat = toMinor(float, currency);
    const openedAt = new Date().toISOString();
    await db.transaction('rw', db.shifts, db.outbox, async () => {
      await db.shifts.put({ id, registerCode: register!, storeCode, cashierId: getSession().actorId, openingFloat, openedAt, status: 'OPEN', _pending: 1 });
      await syncManager.enqueue('shift', 'open', { id, registerCode: register, openingFloat, openedAt }, { table: 'shifts', id });
    });
  };
  const close = async () => {
    if (!shift) return;
    const countedCash = toMinor(counted, currency);
    await db.shifts.update(shift.id, { status: 'CLOSED', countedCash, _pending: 1 });
    await syncManager.enqueue('shift', 'close', { shiftId: shift.id, countedCash, closedAt: new Date().toISOString() });
    setCounted('');
  };

  return (
    <>
      <Card title={`Register · ${storeCode}`}>
        <div className="row">
          {registers?.map((r) => <button key={r.id} className={register === r.code ? 'primary' : ''} onClick={() => pickRegister(r.code)} disabled={!!shift}>{r.code}</button>)}
        </div>
      </Card>
      {register && !shift && (
        <Card title="Open shift">
          <Field label={`Opening float (${currency})`}><input inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} /></Field>
          <button className="primary" style={{ marginTop: '0.75rem' }} onClick={() => void open()}>Open shift on {register}</button>
        </Card>
      )}
      {shift && stats && (
        <Card title={`Shift open since ${new Date(shift.openedAt).toLocaleTimeString()}`}>
          <div className="grid">
            <Stat label="Receipts" value={stats.count} />
            <Stat label="Sales" value={fmt(stats.total)} />
            <Stat label="Expected cash" value={fmt(stats.expected)} />
          </div>
          <Field label="Counted cash in drawer"><input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          <button className="primary" style={{ marginTop: '0.75rem' }} disabled={!counted} onClick={() => void close()}>Close shift (blind count)</button>
          <p className="muted">The server recomputes expected cash including refunds and records the variance.</p>
        </Card>
      )}
    </>
  );
}
