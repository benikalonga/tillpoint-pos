import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { ah, requireRole } from '../http/context';

export const domainRouter = Router();

const q = z.object({ store: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

/** End-of-day "Z report": totals by tender, tax class and hour for one store. */
domainRouter.get(
  '/reports/z-report',
  requireRole('SUPERVISOR'),
  ah(async (req, res) => {
    const { store, date } = q.parse(req.query);
    const [totals] = await pool.query(
      `SELECT COUNT(*) AS receipts, CAST(COALESCE(SUM(total), 0) AS SIGNED) AS gross_sales, CAST(COALESCE(SUM(discount), 0) AS SIGNED) AS discounts,
              CAST(COALESCE(SUM(tax), 0) AS SIGNED) AS tax, CAST(COALESCE(SUM(price_mismatch), 0) AS SIGNED) AS price_mismatches
       FROM sales WHERE store_code = ? AND DATE(completed_at) = ?`,
      [store, date],
    );
    const tenders = await pool.query(
      `SELECT p.method, CAST(SUM(p.amount) AS SIGNED) AS amount FROM sale_payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.store_code = ? AND DATE(s.completed_at) = ? GROUP BY p.method`,
      [store, date],
    );
    const tax = await pool.query(
      `SELECT l.tax_class, CAST(SUM(l.net) AS SIGNED) AS net, CAST(SUM(l.tax) AS SIGNED) AS tax FROM sale_lines l JOIN sales s ON s.id = l.sale_id
       WHERE s.store_code = ? AND DATE(s.completed_at) = ? GROUP BY l.tax_class`,
      [store, date],
    );
    const [{ refunds }] = await pool.query(
      `SELECT CAST(COALESCE(SUM(r.amount), 0) AS SIGNED) AS refunds FROM refunds r JOIN shifts sh ON sh.id = r.shift_id WHERE sh.store_code = ? AND DATE(r.refunded_at) = ?`,
      [store, date],
    );
    const hourly = await pool.query(
      `SELECT HOUR(completed_at) AS hour, COUNT(*) AS receipts, CAST(SUM(total) AS SIGNED) AS sales FROM sales
       WHERE store_code = ? AND DATE(completed_at) = ? GROUP BY HOUR(completed_at) ORDER BY hour`,
      [store, date],
    );
    res.json({ store, date, totals: { ...totals, refunds }, tenders, tax, hourly });
  }),
);

domainRouter.get(
  '/reports/top-products',
  ah(async (req, res) => {
    const { store, date } = q.parse(req.query);
    const rows = await pool.query(
      `SELECT l.sku, CAST(SUM(l.qty - l.refunded_qty) AS SIGNED) AS units, CAST(SUM(ROUND(l.net * (l.qty - l.refunded_qty) / l.qty)) AS SIGNED) AS revenue FROM sale_lines l JOIN sales s ON s.id = l.sale_id
       WHERE s.store_code = ? AND DATE(s.completed_at) = ? GROUP BY l.sku ORDER BY revenue DESC LIMIT 20`,
      [store, date],
    );
    res.json({ store, date, products: rows });
  }),
);
