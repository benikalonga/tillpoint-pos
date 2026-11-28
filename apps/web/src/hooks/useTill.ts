import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/local';
import { useSession } from '../sync/session';

export function useTill() {
  const { scope } = useSession();
  const storeCode = scope.split(',')[0] ?? '';
  const data = useLiveQuery(async () => {
    const register = (await db.meta.get('register'))?.value ?? '';
    return {
      store: await db.stores.get(storeCode),
      registers: await db.registers.where('storeCode').equals(storeCode).toArray(),
      register,
      shift: register ? await db.shifts.where('registerCode').equals(register).filter((s) => s.status === 'OPEN').first() : undefined,
      pricebook: await db.pricebook.get('CURRENT'),
    };
  }, [storeCode]);
  return { storeCode, ...data, currency: data?.store?.currency ?? 'USD', taxMode: data?.store?.taxMode ?? 'INCLUSIVE' };
}
