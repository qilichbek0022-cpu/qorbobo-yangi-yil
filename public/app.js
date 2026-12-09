const STATUS_META = {
  new: { label: '🆕 Yangi', cls: 'status-new' },
  accepted: { label: '✅ Qabul qilindi', cls: 'status-accepted' },
  completed: { label: '🎅 Borildi', cls: 'status-completed' },
  cancelled: { label: '❌ Bekor qilindi', cls: 'status-cancelled' },
};

let allRequests = [];
let currentFilter = 'all';
let searchQuery = '';
let refreshTimer = null;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('uz-UZ', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'So‘rovda xatolik yuz berdi');
  }
  return data;
}

function renderBotBadge(botInfo) {
  const badge = $('botStatusBadge');
  const banner = $('setupBanner');
  if (botInfo && botInfo.running) {
    badge.className = 'bot-badge online';
    badge.textContent = `● Bot faol: @${botInfo.username}`;
    banner.classList.add('hidden');
  } else {
    badge.className = 'bot-badge offline';
    badge.textContent = '○ Bot ulanmagan';
    banner.classList.remove('hidden');
  }
}

function renderStats(stats) {
  $('statTotal').textContent = stats.total ?? 0;
  $('statNew').textContent = stats.new ?? 0;
  $('statAccepted').textContent = stats.accepted ?? 0;
  $('statCompleted').textContent = stats.completed ?? 0;
  $('statUsers').textContent = stats.botUsers ?? 0;
}

function renderRequests() {
  const container = $('requestsContainer');
  const q = searchQuery.trim().toLowerCase();

  const filtered = allRequests.filter((r) => {
    if (currentFilter !== 'all' && r.status !== currentFilter) return false;
    if (!q) return true;
    const hay = `${r.id} ${r.name} ${r.phone} ${r.address} ${r.telegramUsername || ''} ${r.adminNote || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state glass">
        <div class="big-emoji">🎄</div>
        <h3>Hozircha arizalar topilmadi</h3>
        <p class="muted">Telegram botga arizalar kelib tushganda yoki qo‘lda qo‘shganingizda shu yerda ko‘rinadi.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((r) => {
      const meta = STATUS_META[r.status] || { label: r.status, cls: '' };
      const tgInfo = r.telegramUsername
        ? `<a href="https://t.me/${encodeURIComponent(r.telegramUsername)}" target="_blank" rel="noopener">@${escapeHtml(r.telegramUsername)}</a>`
        : r.telegramId
          ? `ID: ${escapeHtml(r.telegramId)}`
          : 'Qo‘lda kiritilgan';

      return `
        <article class="req-card glass" data-id="${r.id}">
          <div class="req-head">
            <div>
              <h3 class="req-title"><span class="req-id">#${r.id}</span>${escapeHtml(r.name)}</h3>
              <div class="muted small">🕒 ${formatDate(r.createdAt)} • ✈️ ${tgInfo}</div>
            </div>
            <span class="status-badge ${meta.cls}">${meta.label}</span>
          </div>

          <div class="req-info">
            <div class="info-row">
              <span>📞</span>
              <a href="tel:${escapeHtml(r.phone)}"><strong>${escapeHtml(r.phone)}</strong></a>
            </div>
          </div>

          <div class="note-row">
            <input
              type="text"
              class="note-input"
              value="${escapeHtml(r.adminNote || '')}"
              placeholder="Admin izohi (masalan: soat 19:30 da boramiz)..."
            />
            <button class="btn btn-ghost btn-sm save-note-btn" title="Izohni saqlash">💾</button>
          </div>

          <div class="req-actions">
            ${
              r.status !== 'accepted'
                ? `<button class="btn btn-ghost btn-sm status-btn" data-next="accepted">✅ Qabul qilish</button>`
                : ''
            }
            ${
              r.status !== 'completed'
                ? `<button class="btn btn-ghost btn-sm status-btn" data-next="completed">🎅 Borildi</button>`
                : ''
            }
            ${
              r.status !== 'cancelled'
                ? `<button class="btn btn-ghost btn-sm status-btn" data-next="cancelled">❌ Bekor</button>`
                : ''
            }
            <button class="btn btn-danger-ghost btn-sm delete-btn" style="margin-left:auto" title="O‘chirish">🗑</button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');
    allRequests = data.requests || [];
    renderStats(data.stats || {});
    renderBotBadge(data.botInfo);
    renderRequests();
  } catch (err) {
    if (err.message.includes('Avtorizatsiya')) {
      showLogin();
    } else {
      showToast(err.message);
    }
  }
}

function showLogin() {
  clearInterval(refreshTimer);
  $('appView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
  $('passwordInput').focus();
}

function showApp() {
  $('loginView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  loadDashboard();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(loadDashboard, 10000);
}

// Event Listeners
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').classList.add('hidden');
  try {
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('passwordInput').value }),
    });
    $('passwordInput').value = '';
    showApp();
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').classList.remove('hidden');
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

$('filterPills').addEventListener('click', (e) => {
  const btn = e.target.closest('.pill');
  if (!btn) return;
  document.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  currentFilter = btn.dataset.status;
  renderRequests();
});

$('searchInput').addEventListener('input', (e) => {
  searchQuery = e.target.value;
  renderRequests();
});

$('refreshBtn').addEventListener('click', () => {
  loadDashboard();
  showToast('Ma’lumotlar yangilandi');
});

// Request card delegated actions
$('requestsContainer').addEventListener('click', async (e) => {
  const card = e.target.closest('.req-card');
  if (!card) return;
  const id = card.dataset.id;

  const statusBtn = e.target.closest('.status-btn');
  if (statusBtn) {
    const nextStatus = statusBtn.dataset.next;
    try {
      const res = await api(`/api/requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, notifyCustomer: true }),
      });
      showToast(
        res.notified
          ? `#${id} holati yangilandi va mijozga Telegramda xabar yuborildi!`
          : `#${id} holati yangilandi!`
      );
      loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  const saveNoteBtn = e.target.closest('.save-note-btn');
  if (saveNoteBtn) {
    const noteVal = card.querySelector('.note-input').value;
    try {
      await api(`/api/requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ adminNote: noteVal }),
      });
      showToast(`#${id} izohi saqlandi`);
      loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  const deleteBtn = e.target.closest('.delete-btn');
  if (deleteBtn) {
    if (!confirm(`#${id} raqamli arizani o‘chirmoqchimisiz?`)) return;
    try {
      await api(`/api/requests/${id}`, { method: 'DELETE' });
      showToast(`#${id} ariza o‘chirildi`);
      loadDashboard();
    } catch (err) {
      showToast(err.message);
    }
  }
});

// Modals open/close
$('openAddBtn').addEventListener('click', () => {
  $('addModal').classList.remove('hidden');
  $('addName').focus();
});

$('openBroadcastBtn').addEventListener('click', () => {
  $('broadcastResult').classList.add('hidden');
  $('broadcastModal').classList.remove('hidden');
});

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $(btn.dataset.close).classList.add('hidden');
  });
});

// Add manual request
$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/requests', {
      method: 'POST',
      body: JSON.stringify({
        name: $('addName').value,
        phone: $('addPhone').value,
        adminNote: $('addNote').value,
      }),
    });
    $('addForm').reset();
    $('addModal').classList.add('hidden');
    showToast('✅ Yangi ariza qo‘shildi!');
    loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
});

// Broadcast form
$('broadcastForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitBtn = $('broadcastSubmitBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Yuborilmoqda...';
  try {
    const data = await api('/api/broadcast', {
      method: 'POST',
      body: JSON.stringify({ message: $('broadcastText').value }),
    });
    const r = data.result;
    $('broadcastResult').textContent = `✅ Yuborildi: ${r.sent} / ${r.total} ta foydalanuvchiga (xato: ${r.failed})`;
    $('broadcastResult').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Yuborish';
  }
});

// Boot
(async function init() {
  try {
    const me = await api('/api/me');
    if (me.authenticated) {
      showApp();
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
})();
