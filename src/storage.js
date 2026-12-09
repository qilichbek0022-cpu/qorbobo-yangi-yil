const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const REQUESTS_FILE = path.join(DATA_DIR, 'requests.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

const VALID_STATUSES = ['new', 'accepted', 'completed', 'cancelled'];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJson(filePath, fallback) {
  ensureDataDir();
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function getAllRequests() {
  const list = readJson(REQUESTS_FILE, []);
  return list.sort((a, b) => b.id - a.id);
}

function getRequestById(id) {
  const numId = Number(id);
  const list = readJson(REQUESTS_FILE, []);
  return list.find((r) => r.id === numId) || null;
}

function getRequestsByTelegramId(telegramId) {
  const tid = String(telegramId);
  const list = readJson(REQUESTS_FILE, []);
  return list.filter((r) => String(r.telegramId) === tid).sort((a, b) => b.id - a.id);
}

function createRequest({ name, phone, address, telegramId = null, telegramUsername = null, adminNote = '' }) {
  const list = readJson(REQUESTS_FILE, []);
  const nextId = list.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  const now = new Date().toISOString();

  const record = {
    id: nextId,
    name: String(name || '').trim(),
    phone: String(phone || '').trim(),
    address: String(address || '').trim(),
    telegramId: telegramId ? String(telegramId) : null,
    telegramUsername: telegramUsername ? String(telegramUsername).replace(/^@/, '') : null,
    status: 'new',
    adminNote: String(adminNote || '').trim(),
    createdAt: now,
    updatedAt: now,
  };

  list.push(record);
  writeJsonAtomic(REQUESTS_FILE, list);
  return record;
}

function updateRequest(id, patch) {
  const numId = Number(id);
  const list = readJson(REQUESTS_FILE, []);
  const idx = list.findIndex((r) => r.id === numId);
  if (idx === -1) return null;

  const current = list[idx];
  const updated = { ...current };

  if (patch.status !== undefined) {
    if (!VALID_STATUSES.includes(patch.status)) {
      throw new Error('Invalid status');
    }
    updated.status = patch.status;
  }
  if (patch.adminNote !== undefined) {
    updated.adminNote = String(patch.adminNote).trim();
  }
  if (patch.name !== undefined && String(patch.name).trim()) {
    updated.name = String(patch.name).trim();
  }
  if (patch.phone !== undefined && String(patch.phone).trim()) {
    updated.phone = String(patch.phone).trim();
  }
  if (patch.address !== undefined && String(patch.address).trim()) {
    updated.address = String(patch.address).trim();
  }
  updated.updatedAt = new Date().toISOString();

  list[idx] = updated;
  writeJsonAtomic(REQUESTS_FILE, list);
  return updated;
}

function deleteRequest(id) {
  const numId = Number(id);
  const list = readJson(REQUESTS_FILE, []);
  const next = list.filter((r) => r.id !== numId);
  if (next.length === list.length) return false;
  writeJsonAtomic(REQUESTS_FILE, next);
  return true;
}

function upsertUser({ chatId, firstName = '', lastName = '', username = '' }) {
  const cid = String(chatId);
  const users = readJson(USERS_FILE, []);
  const now = new Date().toISOString();
  const idx = users.findIndex((u) => String(u.chatId) === cid);

  if (idx === -1) {
    users.push({
      chatId: cid,
      firstName: String(firstName || ''),
      lastName: String(lastName || ''),
      username: String(username || ''),
      firstSeenAt: now,
      lastSeenAt: now,
    });
  } else {
    users[idx] = {
      ...users[idx],
      firstName: String(firstName || users[idx].firstName || ''),
      lastName: String(lastName || users[idx].lastName || ''),
      username: String(username || users[idx].username || ''),
      lastSeenAt: now,
    };
  }
  writeJsonAtomic(USERS_FILE, users);
}

function getAllUsers() {
  return readJson(USERS_FILE, []);
}

function getStats() {
  const requests = readJson(REQUESTS_FILE, []);
  const users = readJson(USERS_FILE, []);
  return {
    total: requests.length,
    new: requests.filter((r) => r.status === 'new').length,
    accepted: requests.filter((r) => r.status === 'accepted').length,
    completed: requests.filter((r) => r.status === 'completed').length,
    cancelled: requests.filter((r) => r.status === 'cancelled').length,
    botUsers: users.length,
  };
}

module.exports = {
  VALID_STATUSES,
  getAllRequests,
  getRequestById,
  getRequestsByTelegramId,
  createRequest,
  updateRequest,
  deleteRequest,
  upsertUser,
  getAllUsers,
  getStats,
};
