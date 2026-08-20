import express from 'express';
import cors from 'cors';
import db from './db.js';
import { calculateBill } from './calculations.js';

const app = express();

// CORS
app.use(cors());

// JSON body parser
app.use(express.json());

const money = (cents) => cents / 100;

// ==================== EMPLOYEES ====================

app.get('/api/employees', (_req, res) => {
  res.json(
    db
      .prepare(
        'SELECT * FROM employees WHERE active = 1 ORDER BY name'
      )
      .all()
  );
});

app.post('/api/employees', (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const role = String(req.body.role || 'Team member').trim();

    if (!name) {
      return res.status(400).json({
        error: 'Employee name is required.'
      });
    }

    const result = db
      .prepare(
        'INSERT INTO employees (name, role) VALUES (?, ?)'
      )
      .run(name, role || 'Team member');

    const employee = db
      .prepare(
        'SELECT * FROM employees WHERE id = ?'
      )
      .get(result.lastInsertRowid);

    res.status(201).json(employee);
  } catch (error) {
    console.error('Error creating employee:', error);

    res.status(500).json({
      error: error.message
    });
  }
});

app.delete('/api/employees/:id', (req, res) => {
  db
    .prepare(
      'UPDATE employees SET active = 0 WHERE id = ?'
    )
    .run(req.params.id);

  res.status(204).end();
});

// ==================== BILLS ====================

function hydrateBill(id) {
  const bill = db
    .prepare('SELECT * FROM bills WHERE id = ?')
    .get(id);

  if (!bill) return null;

  const participants = db
    .prepare(
      `SELECT e.*
       FROM employees e
       JOIN bill_participants p
         ON p.employee_id = e.id
       WHERE p.bill_id = ?
       ORDER BY e.name`
    )
    .all(id);

  const payer = bill.payer_id
    ? db
        .prepare('SELECT * FROM employees WHERE id = ?')
        .get(bill.payer_id)
    : null;

  const items = db
    .prepare(
      `SELECT *
       FROM bill_items
       WHERE bill_id = ?
       ORDER BY id`
    )
    .all(id)
    .map((item) => ({
      ...item,
      amount: money(item.amount_cents),
      consumers: db
        .prepare(
          `SELECT e.*
           FROM employees e
           JOIN item_consumers c
             ON c.employee_id = e.id
           WHERE c.item_id = ?
           ORDER BY e.name`
        )
        .all(item.id)
    }));

  const result = calculateBill(
    items.map((item) => ({
      ...item,
      splitType: item.split_type,
      consumerIds: item.consumers.map((e) => e.id)
    })),
    participants.map((e) => e.id)
  );

  return {
    ...bill,
    total: money(result.totalCents),
    participants,
    payer,

    items: result.items.map((item, index) => ({
      ...items[index],
      allocations: item.allocations.map((a) => ({
        ...a,
        amount: money(a.cents)
      }))
    })),

    totals: Object.entries(result.totals).map(
      ([employeeId, cents]) => ({
        employee: participants.find(
          (e) => e.id === Number(employeeId)
        ),
        amount: money(cents)
      })
    )
  };
}

app.get('/api/bills', (req, res) => {
  const from = req.query.from || '0000-01-01';
  const to = req.query.to || '9999-12-31';

  const bills = db
    .prepare(
      `SELECT *
       FROM bills
       WHERE bill_date BETWEEN ? AND ?
       ORDER BY bill_date DESC, id DESC`
    )
    .all(from, to)
    .map((bill) => hydrateBill(bill.id));

  res.json(bills);
});

app.get('/api/bills/:id', (req, res) => {
  const bill = hydrateBill(req.params.id);

  if (bill) {
    res.json(bill);
  } else {
    res.status(404).json({
      error: 'Bill not found.'
    });
  }
});

app.post('/api/bills', (req, res) => {
  try {
    const {
      date,
      hotelName,
      payerId,
      participantIds,
      items
    } = req.body;

    if (!date || !String(hotelName || '').trim() || !payerId) {
      throw new Error(
        'Date, hotel name, and payer are required.'
      );
    }

    const normalizedPayerId = Number(payerId);
    const payer = db
      .prepare('SELECT * FROM employees WHERE id = ? AND active = 1')
      .get(normalizedPayerId);

    if (!payer) {
      throw new Error('Select a valid employee who paid the bill.');
    }

    const normalizedItems = (items || []).map((item) => ({
      ...item,
      amount: Number(item.amount),
      consumerIds: item.consumerIds || []
    }));

    const calculated = calculateBill(
      normalizedItems,
      (participantIds || []).map(Number)
    );

    const save = db.transaction(() => {
      const billId = db
        .prepare(
          `INSERT INTO bills
           (bill_date, hotel_name, payer_id)
           VALUES (?, ?, ?)`
        )
        .run(
          date,
          hotelName.trim(),
          normalizedPayerId
        )
        .lastInsertRowid;

      const participantInsert = db.prepare(
        `INSERT INTO bill_participants
         (bill_id, employee_id)
         VALUES (?, ?)`
      );

      participantIds
        .map(Number)
        .forEach((employeeId) => {
          participantInsert.run(
            billId,
            employeeId
          );
        });

      const itemInsert = db.prepare(
        `INSERT INTO bill_items
         (bill_id, name, amount_cents, split_type)
         VALUES (?, ?, ?, ?)`
      );

      const consumerInsert = db.prepare(
        `INSERT INTO item_consumers
         (item_id, employee_id)
         VALUES (?, ?)`
      );

      normalizedItems.forEach((item, index) => {
        const itemId = itemInsert
          .run(
            billId,
            item.name.trim(),
            calculated.items[index].amountCents,
            item.splitType || 'EVERYONE'
          )
          .lastInsertRowid;

        if (item.splitType === 'CONSUMERS_ONLY') {
          item.consumerIds.forEach((id) => {
            consumerInsert.run(itemId, id);
          });
        }
      });

      return billId;
    })();

    res.status(201).json(
      hydrateBill(save)
    );

  } catch (error) {
    console.error('Error creating bill:', error);

    res.status(400).json({
      error: error.message
    });
  }
});

// ==================== MONTHLY SUMMARY ====================

app.get('/api/summary/monthly', (req, res) => {
  const month =
    /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : new Date().toISOString().slice(0, 7);

  const bills = db
    .prepare(
      'SELECT id FROM bills WHERE bill_date LIKE ?'
    )
    .all(`${month}%`)
    .map((b) => hydrateBill(b.id));

  const totals = {};

  bills.forEach((bill) => {
    bill.totals.forEach((row) => {
      totals[row.employee.id] =
        (totals[row.employee.id] || 0) +
        row.amount;
    });
  });

  res.json({
    month,

    total: bills.reduce(
      (sum, b) => sum + b.total,
      0
    ),

    billCount: bills.length,

    employees: Object.entries(totals)
      .map(([id, amount]) => ({
        employee: bills
          .flatMap((b) => b.participants)
          .find(
            (e) => e.id === Number(id)
          ),
        amount
      }))
      .sort(
        (a, b) => b.amount - a.amount
      )
  });
});

// ==================== SERVER ====================

export default app;

if (
  process.env.NODE_ENV !== 'production' &&
  process.env.NODE_ENV !== 'test'
) {
  const port = Number(
    process.env.PORT || 3001
  );

  app.listen(port, () => {
    console.log(
      `Office Ledger API running on port ${port}`
    );
  });
}