import express from 'express';
import cors from 'cors';
import db from './db.js';
import { calculateBill } from './calculations.js';
import {
  authenticateUser,
  createToken,
  createUser,
  requireAuth
} from './auth.js';

const app = express();

// CORS
app.use(cors());

// JSON body parser
app.use(express.json());

const money = (cents) => cents / 100;

// ==================== AUTHENTICATION ====================

app.post('/api/auth/register', (req, res) => {
  try {
    const user = createUser(req.body.email, req.body.password);
    res.status(201).json({ user, token: createToken(user) });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const user = authenticateUser(req.body.email, req.body.password);
    res.json({ user, token: createToken(user) });
  } catch (error) {
    res.status(401).json({ error: error.message });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.use('/api', requireAuth);

// ==================== EMPLOYEES ====================

app.get('/api/employees', (req, res) => {
  res.json(
    db
      .prepare(
        'SELECT * FROM employees WHERE active = 1 AND user_id = ? ORDER BY name'
      )
      .all(req.user.id)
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
        'INSERT INTO employees (name, role, user_id) VALUES (?, ?, ?)'
      )
      .run(name, role || 'Team member', req.user.id);

    const employee = db
      .prepare(
        'SELECT * FROM employees WHERE id = ? AND user_id = ?'
      )
      .get(result.lastInsertRowid, req.user.id);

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
      'UPDATE employees SET active = 0 WHERE id = ? AND user_id = ?'
    )
    .run(req.params.id, req.user.id);

  res.status(204).end();
});

// ==================== BILLS ====================

function hydrateBill(id, userId) {
  const bill = db
    .prepare('SELECT * FROM bills WHERE id = ? AND user_id = ?')
    .get(id, userId);

  if (!bill) return null;

  const participants = db
    .prepare(
      `SELECT e.*
       FROM employees e
       JOIN bill_participants p
         ON p.employee_id = e.id
       WHERE p.bill_id = ? AND e.user_id = ?
       ORDER BY e.name`
    )
     .all(id, userId);

  const payer = bill.payer_id
    ? db
        .prepare('SELECT * FROM employees WHERE id = ? AND user_id = ?')
        .get(bill.payer_id, userId)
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
            WHERE c.item_id = ? AND e.user_id = ?
           ORDER BY e.name`
        )
          .all(item.id, userId)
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
       WHERE user_id = ? AND bill_date BETWEEN ? AND ?
       ORDER BY bill_date DESC, id DESC`
    )
     .all(req.user.id, from, to)
     .map((bill) => hydrateBill(bill.id, req.user.id));

  res.json(bills);
});

app.get('/api/bills/:id', (req, res) => {
  const bill = hydrateBill(req.params.id, req.user.id);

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
      .prepare(
        'SELECT * FROM employees WHERE id = ? AND user_id = ? AND active = 1'
      )
      .get(normalizedPayerId, req.user.id);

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

    const participantIdsAsNumbers = (participantIds || []).map(Number);
    const ownedParticipants = db
      .prepare(
        'SELECT id FROM employees WHERE user_id = ? AND active = 1'
      )
      .all(req.user.id)
      .map((employee) => employee.id);

    if (participantIdsAsNumbers.some((id) => !ownedParticipants.includes(id))) {
      throw new Error('Select valid employees from your workspace.');
    }

    const save = db.transaction(() => {
      const billId = db
        .prepare(
          `INSERT INTO bills
           (bill_date, hotel_name, payer_id, user_id)
           VALUES (?, ?, ?, ?)`
        )
        .run(
          date,
          hotelName.trim(),
          normalizedPayerId,
          req.user.id
        )
        .lastInsertRowid;

      const participantInsert = db.prepare(
        `INSERT INTO bill_participants
         (bill_id, employee_id)
         VALUES (?, ?)`
      );

      participantIdsAsNumbers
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
      hydrateBill(save, req.user.id)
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
      'SELECT id FROM bills WHERE user_id = ? AND bill_date LIKE ?'
    )
    .all(req.user.id, `${month}%`)
    .map((b) => hydrateBill(b.id, req.user.id));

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