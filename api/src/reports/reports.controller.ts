import { BadRequestException, Controller, ForbiddenException, Get, Query, Req } from '@nestjs/common';
import { Db } from '../db/db.service';
import { Perm, Roles } from '../auth/guards';

type Col = { key: string; label: string; money?: boolean; num?: boolean };
const D = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
const M = (e: string) => `(${e})::numeric(14,2)::text`;

/** Each report: title, columns, and a query taking ($1 from, $2 to) as dates. Money is returned as exact decimal strings. */
const REPORTS: Record<string, { title: string; adminOnly?: boolean; cols: Col[]; sql: string; snapshot?: boolean }> = {
  sales: { title: 'Sales (invoices)', cols: [{ key: 'date', label: 'Date' }, { key: 'invoice_no', label: 'Invoice' }, { key: 'customer', label: 'Shop / customer' }, { key: 'area', label: 'Area' }, { key: 'driver', label: 'Driver' },
    { key: 'subtotal', label: 'Before GST', money: true }, { key: 'tax', label: 'GST', money: true }, { key: 'total', label: 'Total', money: true }, { key: 'paid', label: 'Paid', money: true }, { key: 'due', label: 'Due', money: true }, { key: 'status', label: 'Status' }],
    sql: `SELECT ${D('i.invoice_date')}::text AS date, i.invoice_no, cu.name AS customer, a.name AS area, COALESCE(u.name,'Office') AS driver, ${M('i.subtotal')} AS subtotal, ${M('i.tax_total')} AS tax, ${M('i.grand_total')} AS total, ${M('i.paid_amount')} AS paid, ${M('i.grand_total - i.paid_amount')} AS due, i.payment_status AS status
          FROM invoices i JOIN customers cu ON cu.id=i.customer_id JOIN areas a ON a.id=i.area_id LEFT JOIN users u ON u.id=i.driver_id
          WHERE i.status='POSTED' AND ${D('i.invoice_date')} BETWEEN $1 AND $2 ORDER BY i.invoice_date` },
  collections: { title: 'Payments received', cols: [{ key: 'date', label: 'Date' }, { key: 'receipt_no', label: 'Receipt' }, { key: 'customer', label: 'Shop / customer' }, { key: 'collector', label: 'Collected by' }, { key: 'mode', label: 'Mode' }, { key: 'amount', label: 'Amount', money: true }],
    sql: `SELECT ${D('p.paid_at')}::text AS date, p.receipt_no, cu.name AS customer, COALESCE(u.name,'Office') AS collector, p.mode, ${M('p.amount')} AS amount
          FROM customer_payments p JOIN customers cu ON cu.id=p.customer_id LEFT JOIN users u ON u.id=p.collected_by WHERE p.status='POSTED' AND ${D('p.paid_at')} BETWEEN $1 AND $2 ORDER BY p.paid_at` },
  outstanding: { title: 'Shops: outstanding balances (as of today)', snapshot: true, cols: [{ key: 'name', label: 'Shop / customer' }, { key: 'area', label: 'Area' }, { key: 'phone', label: 'Phone' }, { key: 'credit_limit', label: 'Credit limit', money: true }, { key: 'outstanding', label: 'Outstanding', money: true }, { key: 'last_payment', label: 'Last payment' }],
    sql: `SELECT o.name, a.name AS area, COALESCE(o.phone,'') AS phone, ${M('o.credit_limit')} AS credit_limit, ${M('o.outstanding')} AS outstanding, COALESCE(${D('o.last_payment_at')}::text,'') AS last_payment
          FROM v_customer_outstanding o JOIN areas a ON a.id=o.area_id WHERE o.outstanding <> 0 AND $1::date IS NOT NULL AND $2::date IS NOT NULL ORDER BY o.outstanding DESC` },
  expenses: { title: 'Expenses', cols: [{ key: 'date', label: 'Date' }, { key: 'category', label: 'Category' }, { key: 'amount', label: 'Amount', money: true }, { key: 'mode', label: 'Mode' }, { key: 'payee', label: 'Paid to' }, { key: 'note', label: 'Note' }, { key: 'by', label: 'Entered by' }],
    sql: `SELECT e.expense_date::text AS date, c.name AS category, ${M('e.amount')} AS amount, e.mode, COALESCE(e.payee,'') AS payee, COALESCE(e.note,'') AS note, u.name AS by
          FROM expenses e JOIN expense_categories c ON c.id=e.category_id JOIN users u ON u.id=e.created_by WHERE e.voided_at IS NULL AND e.approval_status='APPROVED' AND e.expense_date BETWEEN $1 AND $2 ORDER BY e.expense_date, e.created_at` },
  purchases: { title: 'Purchases from vendors', cols: [{ key: 'date', label: 'Bill date' }, { key: 'purchase_no', label: 'Purchase no' }, { key: 'vendor', label: 'Vendor' }, { key: 'bill_no', label: 'Vendor bill' }, { key: 'total', label: 'Total', money: true }],
    sql: `SELECT p.bill_date::text AS date, p.purchase_no, v.name AS vendor, p.bill_no, ${M('p.total')} AS total FROM purchase_invoices p JOIN vendors v ON v.id=p.vendor_id WHERE p.status='POSTED' AND p.bill_date BETWEEN $1 AND $2 ORDER BY p.bill_date` },
  vendors: { title: 'Vendors: payments and balance payable', cols: [{ key: 'vendor', label: 'Vendor' }, { key: 'bought', label: 'Purchased in period', money: true }, { key: 'paid', label: 'Paid in period', money: true }, { key: 'balance', label: 'Balance payable now', money: true }],
    sql: `SELECT v.name AS vendor,
            ${M(`COALESCE((SELECT SUM(credit) FROM party_ledger l WHERE l.party_type='VENDOR' AND l.party_id=v.id AND l.entry_date BETWEEN $1 AND $2),0)`)} AS bought,
            ${M(`COALESCE((SELECT SUM(debit) FROM party_ledger l WHERE l.party_type='VENDOR' AND l.party_id=v.id AND l.entry_date BETWEEN $1 AND $2),0)`)} AS paid,
            ${M(`COALESCE((SELECT SUM(credit-debit) FROM party_ledger l WHERE l.party_type='VENDOR' AND l.party_id=v.id),0)`)} AS balance
          FROM vendors v ORDER BY v.name` },
  stock: { title: 'Stock on hand (as of today)', snapshot: true, cols: [{ key: 'item', label: 'Item' }, { key: 'kind', label: 'Type' }, { key: 'location', label: 'Location' }, { key: 'qty', label: 'Qty', num: true }, { key: 'unit', label: 'Unit' }, { key: 'value', label: 'Value at cost', money: true }],
    sql: `SELECT i.name AS item, i.kind::text AS kind, l.name AS location, b.qty::text AS qty, i.base_unit AS unit, ${M('b.qty * i.avg_cost')} AS value
          FROM stock_balances b JOIN items i ON i.id=b.item_id JOIN locations l ON l.id=b.location_id WHERE b.qty <> 0 AND $1::date IS NOT NULL AND $2::date IS NOT NULL ORDER BY i.name, l.name` },
  rice: { title: 'Rice stock: day by day (opening, bought, used, wasted, closing, value)', cols: [{ key: 'date', label: 'Date' }, { key: 'opening', label: 'Opening (kg)', num: true }, { key: 'bought', label: 'Bought (kg)', num: true }, { key: 'rate', label: 'Avg buy rate ₹/kg', money: true },
    { key: 'used', label: 'Used in production (kg)', num: true }, { key: 'wasted', label: 'Wastage / damage (kg)', num: true }, { key: 'adjusted', label: 'Adjustments (kg)', num: true }, { key: 'closing', label: 'Closing (kg)', num: true }, { key: 'value', label: 'Closing value', money: true }],
    sql: `WITH rice AS (SELECT id, avg_cost FROM items WHERE kind='RAW' AND name ILIKE '%rice%'),
            before AS (SELECT COALESCE(SUM(m.qty),0) AS q, COALESCE(SUM(m.qty*r.avg_cost),0) AS v FROM stock_movements m JOIN rice r ON r.id=m.item_id WHERE ${D('m.moved_at')} < $1::date),
            day AS (SELECT ${D('m.moved_at')} AS d, SUM(m.qty) AS net, SUM(m.qty*r.avg_cost) AS net_v,
                      COALESCE(SUM(m.qty) FILTER (WHERE m.reason IN ('OPENING','PURCHASE')),0) AS bought, COALESCE(SUM(m.qty*m.unit_cost) FILTER (WHERE m.reason='PURCHASE'),0) AS bought_v, COALESCE(SUM(m.qty) FILTER (WHERE m.reason='PURCHASE'),0) AS bought_p,
                      COALESCE(-SUM(m.qty) FILTER (WHERE m.reason='PRODUCTION_OUT'),0) AS used, COALESCE(-SUM(m.qty) FILTER (WHERE m.reason IN ('DAMAGE','EXPIRY','WASTAGE')),0) AS wasted, COALESCE(SUM(m.qty) FILTER (WHERE m.reason='ADJUSTMENT'),0) AS adjusted
                    FROM stock_movements m JOIN rice r ON r.id=m.item_id WHERE ${D('m.moved_at')} BETWEEN $1::date AND $2::date GROUP BY 1)
          SELECT d.d::text AS date, (b.q + SUM(d.net) OVER (ORDER BY d.d) - d.net)::numeric(14,3)::text AS opening, d.bought::numeric(14,3)::text AS bought,
                 ${M('CASE WHEN d.bought_p > 0 THEN d.bought_v / d.bought_p ELSE 0 END')} AS rate, d.used::numeric(14,3)::text AS used, d.wasted::numeric(14,3)::text AS wasted, d.adjusted::numeric(14,3)::text AS adjusted,
                 (b.q + SUM(d.net) OVER (ORDER BY d.d))::numeric(14,3)::text AS closing, ${M('b.v + SUM(d.net_v) OVER (ORDER BY d.d)')} AS value
          FROM day d CROSS JOIN before b ORDER BY d.d` },
  profit_product: { title: 'Profit by product (before returns)', adminOnly: true, cols: [{ key: 'name', label: 'Product' }, { key: 'qty', label: 'Quantity sold', num: true }, { key: 'revenue', label: 'Revenue (before GST)', money: true }, { key: 'cogs', label: 'Cost of goods', money: true }, { key: 'profit', label: 'Gross profit', money: true }, { key: 'margin', label: 'Margin %', num: true }],
    sql: `SELECT i.name AS name, SUM(l.qty_base)::numeric(14,3)::text AS qty, ${M('SUM(l.line_total / (1 + l.gst_rate/100))')} AS revenue, ${M('SUM(l.qty_base * l.unit_cost)')} AS cogs,
            ${M('SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost)')} AS profit,
            COALESCE(round(100 * SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) / NULLIF(SUM(l.line_total / (1 + l.gst_rate/100)),0), 1)::text, '0') AS margin
          FROM invoice_lines l JOIN invoices inv ON inv.id=l.invoice_id JOIN items i ON i.id=l.item_id 
          WHERE inv.status='POSTED' AND ${D('inv.invoice_date')} BETWEEN $1 AND $2 GROUP BY i.name ORDER BY SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) DESC` },
  profit_area: { title: 'Profit by area (before returns)', adminOnly: true, cols: [{ key: 'name', label: 'Area' }, { key: 'qty', label: 'Quantity sold', num: true }, { key: 'revenue', label: 'Revenue (before GST)', money: true }, { key: 'cogs', label: 'Cost of goods', money: true }, { key: 'profit', label: 'Gross profit', money: true }, { key: 'margin', label: 'Margin %', num: true }],
    sql: `SELECT ar.name AS name, SUM(l.qty_base)::numeric(14,3)::text AS qty, ${M('SUM(l.line_total / (1 + l.gst_rate/100))')} AS revenue, ${M('SUM(l.qty_base * l.unit_cost)')} AS cogs,
            ${M('SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost)')} AS profit,
            COALESCE(round(100 * SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) / NULLIF(SUM(l.line_total / (1 + l.gst_rate/100)),0), 1)::text, '0') AS margin
          FROM invoice_lines l JOIN invoices inv ON inv.id=l.invoice_id JOIN items i ON i.id=l.item_id JOIN areas ar ON ar.id=inv.area_id
          WHERE inv.status='POSTED' AND ${D('inv.invoice_date')} BETWEEN $1 AND $2 GROUP BY ar.name ORDER BY SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) DESC` },
  profit_kind: { title: 'Profit by product type (before returns)', adminOnly: true, cols: [{ key: 'name', label: 'Type' }, { key: 'qty', label: 'Quantity sold', num: true }, { key: 'revenue', label: 'Revenue (before GST)', money: true }, { key: 'cogs', label: 'Cost of goods', money: true }, { key: 'profit', label: 'Gross profit', money: true }, { key: 'margin', label: 'Margin %', num: true }],
    sql: `SELECT i.kind::text AS name, SUM(l.qty_base)::numeric(14,3)::text AS qty, ${M('SUM(l.line_total / (1 + l.gst_rate/100))')} AS revenue, ${M('SUM(l.qty_base * l.unit_cost)')} AS cogs,
            ${M('SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost)')} AS profit,
            COALESCE(round(100 * SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) / NULLIF(SUM(l.line_total / (1 + l.gst_rate/100)),0), 1)::text, '0') AS margin
          FROM invoice_lines l JOIN invoices inv ON inv.id=l.invoice_id JOIN items i ON i.id=l.item_id 
          WHERE inv.status='POSTED' AND ${D('inv.invoice_date')} BETWEEN $1 AND $2 GROUP BY i.kind ORDER BY SUM(l.line_total / (1 + l.gst_rate/100) - l.qty_base * l.unit_cost) DESC` },
  drivercash: { title: 'Driver cash counts and settlements', cols: [{ key: 'date', label: 'Date' }, { key: 'driver', label: 'Driver' }, { key: 'billed', label: 'Billed', money: true }, { key: 'credit', label: 'Given on credit', money: true }, { key: 'expected', label: 'Expected cash', money: true }, { key: 'counted', label: 'Counted by driver', money: true }, { key: 'diff', label: 'Count difference', money: true }, { key: 'notes', label: 'Driver note' }, { key: 'handed', label: 'Handed to office', money: true }],
    sql: `SELECT k.count_date::text AS date, u.name AS driver, ${M('k.billed_today')} AS billed, ${M('k.credit_given')} AS credit, ${M('k.expected_cash')} AS expected, ${M('k.counted_total')} AS counted, ${M('k.difference')} AS diff, COALESCE(k.notes,'') AS notes,
            COALESCE((SELECT ${M('s.cash_handed')} FROM driver_cash_settlements s WHERE s.driver_id=k.driver_id AND s.settle_date=k.count_date AND s.voided_at IS NULL),'') AS handed
          FROM driver_cash_counts k JOIN users u ON u.id=k.driver_id WHERE k.voided_at IS NULL AND k.count_date BETWEEN $1 AND $2 ORDER BY k.count_date, u.name` },
  payroll: { title: 'Salaries (pay slips)', adminOnly: true, cols: [{ key: 'month', label: 'Month' }, { key: 'name', label: 'Employee' }, { key: 'type', label: 'Pay type' }, { key: 'days', label: 'Payable days', num: true }, { key: 'gross', label: 'Gross', money: true }, { key: 'advance', label: 'Advance recovered', money: true }, { key: 'net', label: 'Net pay', money: true }, { key: 'status', label: 'Status' }, { key: 'paid_on', label: 'Paid on' }],
    sql: `SELECT p.month, e.name, p.pay_type AS type, p.payable_days::text AS days, ${M('p.gross')} AS gross, ${M('p.advance_deduction')} AS advance, ${M('p.net')} AS net, p.status, COALESCE(p.paid_on::text,'') AS paid_on
          FROM payslips p JOIN employees e ON e.id=p.employee_id WHERE p.status<>'VOID' AND p.month BETWEEN to_char($1::date,'YYYY-MM') AND to_char($2::date,'YYYY-MM') ORDER BY p.month, e.name` },
  attendance: { title: 'Attendance', cols: [{ key: 'date', label: 'Date' }, { key: 'name', label: 'Employee' }, { key: 'designation', label: 'Role' }, { key: 'status', label: 'Status' }, { key: 'wage', label: 'Day’s pay (daily staff)', money: true }],
    sql: `SELECT a.work_date::text AS date, e.name, COALESCE(e.designation,'') AS designation, a.status, COALESCE(${M('a.wage')},'') AS wage FROM attendance a JOIN employees e ON e.id=a.employee_id WHERE a.work_date BETWEEN $1 AND $2 ORDER BY a.work_date, e.name` },
};

@Roles('ADMIN', 'MANAGER')
@Controller('reports')
export class ReportsController {
  constructor(private db: Db) {}

  @Get('catalog')
  catalog(@Req() req: any) {
    return Object.entries(REPORTS).filter(([, r]) => !r.adminOnly || req.ctx.role === 'ADMIN').map(([id, r]) => ({ id, title: r.title, snapshot: !!r.snapshot }));
  }

  @Perm('reports.export') @Get('export')
  export(@Req() req: any, @Query('type') type: string, @Query('from') from: string, @Query('to') to: string) {
    const r = REPORTS[type]; if (!r) throw new BadRequestException('Unknown report');
    if (r.adminOnly && req.ctx.role !== 'ADMIN') throw new ForbiddenException('Only the admin can download this report');
    for (const d of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(d ?? '')) throw new BadRequestException('from and to must be YYYY-MM-DD');
    if (from > to) throw new BadRequestException('From date is after To date');
    if ((Date.parse(to) - Date.parse(from)) / 864e5 > 370) throw new BadRequestException('Choose a period of at most one year');
    return this.db.tx(req.ctx, async c => {
      const rows = (await c.query(r.sql, [from, to])).rows;
      const totals: Record<string, string> = {};
      for (const col of r.cols) if (col.money) totals[col.key] = rows.reduce((a, x) => a + Math.round(Number(x[col.key] || 0) * 100), 0) / 100 + '';
      return { id: type, title: r.title, from, to, snapshot: !!r.snapshot, columns: r.cols, rows, totals };
    });
  }
}
