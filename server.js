const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { ADMIN_PASSWORD, PORT } = require('./src/config');
const storage = require('./src/storage');
const bot = require('./src/bot');

const PUBLIC_DIR = path.join(__dirname, 'public');
const activeSessions = new Set();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const result = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

function isAuthenticated(req) {
  const cookies = parseCookies(req);
  const token = cookies.qorbobo_session;
  return Boolean(token && activeSessions.has(token));
}

function verifyPassword(input) {
  const a = Buffer.from(String(input || ''), 'utf8');
  const b = Buffer.from(String(ADMIN_PASSWORD), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function escapeCsv(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function serveStatic(req, res, pathname) {
  const cleanPath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Topilmadi');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

async function handleApi(req, res, urlObj) {
  const { pathname } = urlObj;
  const method = req.method;

  // Auth routes
  if (method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, {
      authenticated: isAuthenticated(req),
      botInfo: bot.getBotInfo(),
    });
  }

  if (method === 'POST' && pathname === '/api/login') {
    const body = await readJsonBody(req);
    if (!verifyPassword(body.password)) {
      return sendJson(res, 401, { error: 'Parol noto‘g‘ri!' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    activeSessions.add(token);
    return sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': `qorbobo_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`,
      }
    );
  }

  if (method === 'POST' && pathname === '/api/logout') {
    const cookies = parseCookies(req);
    if (cookies.qorbobo_session) {
      activeSessions.delete(cookies.qorbobo_session);
    }
    return sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': 'qorbobo_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
      }
    );
  }

  // Protected API routes
  if (!isAuthenticated(req)) {
    return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });
  }

  if (method === 'GET' && pathname === '/api/dashboard') {
    return sendJson(res, 200, {
      stats: storage.getStats(),
      botInfo: bot.getBotInfo(),
      requests: storage.getAllRequests(),
    });
  }

  if (method === 'POST' && pathname === '/api/requests') {
    const body = await readJsonBody(req);
    if (!body.name || !body.phone) {
      return sendJson(res, 400, { error: 'Ism va telefon raqam majburiy!' });
    }
    const created = storage.createRequest({
      name: body.name,
      phone: body.phone,
      adminNote: body.adminNote || '',
    });
    bot.notifyAdminsNewRequest(created).catch(() => {});
    return sendJson(res, 201, { request: created });
  }

  const reqMatch = pathname.match(/^\/api\/requests\/(\d+)$/);
  if (reqMatch) {
    const id = reqMatch[1];

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const before = storage.getRequestById(id);
      if (!before) {
        return sendJson(res, 404, { error: 'Ariza topilmadi' });
      }
      const updated = storage.updateRequest(id, {
        status: body.status,
        adminNote: body.adminNote,
        name: body.name,
        phone: body.phone,
        address: body.address,
      });

      let notified = false;
      if (body.notifyCustomer && body.status && body.status !== before.status) {
        notified = await bot.notifyCustomerStatus(updated);
      }
      return sendJson(res, 200, { request: updated, notified });
    }

    if (method === 'DELETE') {
      const ok = storage.deleteRequest(id);
      if (!ok) {
        return sendJson(res, 404, { error: 'Ariza topilmadi' });
      }
      return sendJson(res, 200, { ok: true });
    }
  }

  if (method === 'POST' && pathname === '/api/broadcast') {
    const body = await readJsonBody(req);
    const message = String(body.message || '').trim();
    if (!message) {
      return sendJson(res, 400, { error: 'Xabar matnini kiriting!' });
    }
    const result = await bot.broadcastMessage(message);
    return sendJson(res, 200, { ok: true, result });
  }

  if (method === 'GET' && pathname === '/api/export.csv') {
    const requests = storage.getAllRequests();
    const header = ['ID', 'Ism', 'Telefon', 'Holat', 'Telegram', 'Izoh', 'Sana'];
    const rows = requests.map((r) => [
      r.id,
      r.name,
      r.phone,
      r.status,
      r.telegramUsername ? `@${r.telegramUsername}` : r.telegramId || '',
      r.adminNote || '',
      r.createdAt,
    ]);
    const csv =
      '\uFEFF' +
      [header, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\r\n');

    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="qorbobo-31-dekabr.csv"',
    });
    res.end(csv);
    return;
  }

  return sendJson(res, 404, { error: 'API topilmadi' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname === '/health') {
      return sendJson(res, 200, { ok: true, bot: bot.getBotInfo() });
    }
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else {
      serveStatic(req, res, urlObj.pathname);
    }
  } catch (err) {
    console.error('Server xatosi:', err);
    sendJson(res, 500, { error: err.message || 'Ichki server xatosi' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🎄 Qorbobo Admin Paneli ishga tushdi: http://localhost:${PORT}`);
  bot.startBot();
});

process.on('SIGINT', () => {
  bot.stopBot();
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  bot.stopBot();
  server.close(() => process.exit(0));
});
