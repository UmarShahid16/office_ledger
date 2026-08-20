import crypto from 'node:crypto';
import db from './db.js';

const tokenSecret = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
const tokenLifetimeSeconds = 60 * 60 * 24 * 30;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = (value) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
};

export const verifyPassword = (password, salt, expectedHash) => {
  const actualHash = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(
    Buffer.from(actualHash, 'hex'),
    Buffer.from(expectedHash, 'hex')
  );
};

export const createUser = (email, password) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) {
    throw new Error('Enter a valid email address.');
  }
  if (String(password || '').length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) {
    throw new Error('An account with this email already exists.');
  }

  const isFirstUser = !db.prepare('SELECT id FROM users LIMIT 1').get();
  const { salt, hash } = hashPassword(password);
  const userId = db.prepare(
    'INSERT INTO users (email, password_hash, password_salt) VALUES (?, ?, ?)'
  ).run(normalizedEmail, hash, salt).lastInsertRowid;

  const hasUsersData = db.prepare(
    'SELECT id FROM employees WHERE user_id IS NULL LIMIT 1'
  ).get() || db.prepare(
    'SELECT id FROM bills WHERE user_id IS NULL LIMIT 1'
  ).get();

  if (isFirstUser && hasUsersData) {
    db.prepare('UPDATE employees SET user_id = ? WHERE user_id IS NULL').run(userId);
    db.prepare('UPDATE bills SET user_id = ? WHERE user_id IS NULL').run(userId);
  }

  return db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId);
};

export const authenticateUser = (email, password) => {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(
    String(email || '').trim().toLowerCase()
  );
  if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) {
    throw new Error('Email or password is incorrect.');
  }
  return { id: user.id, email: user.email };
};

export const createToken = (user) => {
  const payload = {
    userId: user.id,
    exp: Math.floor(Date.now() / 1000) + tokenLifetimeSeconds
  };
  const encodedPayload = encode(payload);
  const signature = crypto
    .createHmac('sha256', tokenSecret)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
};

export const readToken = (token) => {
  try {
    const [encodedPayload, signature] = String(token || '').split('.');
    if (!encodedPayload || !signature) return null;
    const expectedSignature = crypto
      .createHmac('sha256', tokenSecret)
      .update(encodedPayload)
      .digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
      return null;
    }
    const payload = decode(encodedPayload);
    if (!payload.userId || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return db.prepare('SELECT id, email FROM users WHERE id = ?').get(payload.userId) || null;
  } catch {
    return null;
  }
};

export const requireAuth = (req, res, next) => {
  const authorization = req.headers.authorization || '';
  const user = readToken(authorization.replace(/^Bearer\s+/i, ''));
  if (!user) return res.status(401).json({ error: 'Please sign in to continue.' });
  req.user = user;
  next();
};
