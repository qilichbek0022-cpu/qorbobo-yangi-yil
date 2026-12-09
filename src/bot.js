const { BOT_TOKEN, ADMIN_CHAT_IDS } = require('./config');
const storage = require('./storage');

const STATUS_LABELS = {
  new: '🆕 Yangi',
  accepted: '✅ Qabul qilindi',
  completed: '🎅 Borildi (Bajarildi)',
  cancelled: '❌ Bekor qilindi',
};

const sessions = new Map();
let isRunning = false;
let pollOffset = 0;
let botUsername = null;

function isConfigured() {
  return Boolean(BOT_TOKEN);
}

function getBotInfo() {
  return {
    configured: isConfigured(),
    running: isRunning,
    username: botUsername,
    adminChatIdsCount: ADMIN_CHAT_IDS.length,
  };
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function tgApi(method, payload = {}) {
  if (!BOT_TOKEN) {
    throw new Error('BOT_TOKEN sozlanmagan');
  }
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/${method}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram API (${method}): ${data.description || 'Unknown error'}`);
  }
  return data.result;
}

function mainMenuKeyboard() {
  return {
    keyboard: [
      [{ text: '🎅 Qorbobo chaqirish' }],
      [{ text: '📋 Mening arizam' }],
    ],
    resize_keyboard: true,
  };
}

function cancelKeyboard(extraRows = []) {
  return {
    keyboard: [...extraRows, [{ text: '❌ Bekor qilish' }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function formatAdminCard(req) {
  const statusText = STATUS_LABELS[req.status] || req.status;
  const lines = [
    `🎅 <b>Qorbobo buyurtmasi #${req.id}</b>`,
    `Holati: <b>${statusText}</b>`,
    ``,
    `👤 <b>Ism:</b> ${escapeHtml(req.name)}`,
    `📞 <b>Telefon:</b> <code>${escapeHtml(req.phone)}</code>`,
  ];

  if (req.telegramUsername) {
    lines.push(`✈️ <b>Telegram:</b> @${escapeHtml(req.telegramUsername)}`);
  } else if (req.telegramId) {
    lines.push(`✈️ <b>Telegram ID:</b> <code>${escapeHtml(req.telegramId)}</code>`);
  }
  if (req.adminNote) {
    lines.push(`📝 <b>Izoh:</b> ${escapeHtml(req.adminNote)}`);
  }

  return lines.join('\n');
}

function adminStatusInlineKeyboard(reqId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ Qabul qilish', callback_data: `status:${reqId}:accepted` },
        { text: '🎅 Borildi', callback_data: `status:${reqId}:completed` },
      ],
      [{ text: '❌ Bekor qilish', callback_data: `status:${reqId}:cancelled` }],
    ],
  };
}

async function notifyAdminsNewRequest(req) {
  if (!isConfigured() || ADMIN_CHAT_IDS.length === 0) return;

  const text = formatAdminCard(req);
  const reply_markup = adminStatusInlineKeyboard(req.id);

  for (const adminId of ADMIN_CHAT_IDS) {
    try {
      await tgApi('sendMessage', {
        chat_id: adminId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup,
      });
    } catch (err) {
      console.error(`Admin (${adminId}) ga xabar yuborishda xato:`, err.message);
    }
  }
}

async function notifyCustomerStatus(req) {
  if (!isConfigured() || !req.telegramId) return false;

  let text = '';
  if (req.status === 'accepted') {
    text = `✅ <b>Arizangiz (#${req.id}) qabul qilindi!</b>\n\n🎅 31-dekabr kuni Qorbobo uyingizga tashrif buyuradi. Tez orada siz bilan telefon orqali bog‘lanamiz!`;
    if (req.adminNote) {
      text += `\n📝 Izoh: ${escapeHtml(req.adminNote)}`;
    }
    text += `\n\n🎄 Yangi yilingiz muborak bo‘lsin!`;
  } else if (req.status === 'completed') {
    text = `🎅🎄 <b>Arizangiz (#${req.id}) bajarildi!</b>\n\nBizni tanlaganingiz uchun rahmat! Yangi yil oilangizga baxt va omad olib kelsin! ✨`;
  } else if (req.status === 'cancelled') {
    text = `❌ <b>Arizangiz (#${req.id}) bekor qilindi.</b>\n\nAgar qayta ariza qoldirmoqchi bo'lsangiz, "🎅 Qorbobo chaqirish" tugmasini bosing.`;
  } else {
    return false;
  }

  try {
    await tgApi('sendMessage', {
      chat_id: req.telegramId,
      text,
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });
    return true;
  } catch (err) {
    console.error(`Mijoz (${req.telegramId}) ga xabar yuborishda xato:`, err.message);
    return false;
  }
}

async function broadcastMessage(text) {
  if (!isConfigured()) {
    throw new Error('Telegram bot sozlanmagan (BOT_TOKEN kiritilmagan)');
  }
  const users = storage.getAllUsers();
  let sent = 0;
  let failed = 0;

  for (const user of users) {
    try {
      await tgApi('sendMessage', {
        chat_id: user.chatId,
        text,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🎅 Qorbobo chaqirish (Ariza qoldirish)', callback_data: 'start_order' }]],
        },
      });
      sent += 1;
    } catch {
      failed += 1;
    }
    // Telegram rate limitga tushmaslik uchun kichik pauza
    await new Promise((r) => setTimeout(r, 40));
  }

  return { total: users.length, sent, failed };
}

async function startOrderFlow(chatId, from) {
  const suggestedName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  sessions.set(String(chatId), {
    step: 'name',
    data: {
      telegramId: String(chatId),
      telegramUsername: from.username || null,
    },
  });

  const extraRows = suggestedName ? [[{ text: suggestedName }]] : [];
  await tgApi('sendMessage', {
    chat_id: chatId,
    text: '🎄 <b>1/2. Ismingizni kiriting:</b>\n(Pastdagi tugmani bosishingiz yoki boshqa ism yozishingiz mumkin)',
    parse_mode: 'HTML',
    reply_markup: cancelKeyboard(extraRows),
  });
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const key = String(chatId);
  const from = msg.from || {};
  const text = (msg.text || '').trim();

  storage.upsertUser({
    chatId: key,
    firstName: from.first_name,
    lastName: from.last_name,
    username: from.username,
  });

  if (text === '/id') {
    await tgApi('sendMessage', {
      chat_id: chatId,
      text: `🆔 Sizning Telegram Chat ID raqamingiz:\n<code>${key}</code>\n\nAgar siz admin bo'lsangiz, ushbu raqamni <code>.env</code> fayldagi <code>ADMIN_CHAT_ID</code> qatoriga yozing.`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (text === '/admin') {
    if (!ADMIN_CHAT_IDS.includes(key)) {
      await tgApi('sendMessage', {
        chat_id: chatId,
        text: `⛔ Bu buyruq faqat adminlar uchun.\nSizning ID: <code>${key}</code>`,
        parse_mode: 'HTML',
      });
      return;
    }
    const stats = storage.getStats();
    await tgApi('sendMessage', {
      chat_id: chatId,
      text: [
        '📊 <b>Qorbobo buyurtmalari statistikasi</b>',
        '',
        `📋 Jami arizalar: <b>${stats.total}</b>`,
        `🆕 Yangi: <b>${stats.new}</b>`,
        `✅ Qabul qilingan: <b>${stats.accepted}</b>`,
        `🎅 Borildi: <b>${stats.completed}</b>`,
        `❌ Bekor qilingan: <b>${stats.cancelled}</b>`,
        `👥 Bot foydalanuvchilari: <b>${stats.botUsers}</b>`,
      ].join('\n'),
      parse_mode: 'HTML',
    });
    return;
  }

  if (text === '/start' || text === '❌ Bekor qilish') {
    sessions.delete(key);
    const greeting =
      text === '❌ Bekor qilish'
        ? 'Ariza bekor qilindi. Istalgan vaqtda qayta ariza qoldirishingiz mumkin! 🎄'
        : [
            '🎄🎅 <b>Assalomu alaykum! Yangi yilingiz muborak bo‘lsin!</b>',
            '',
            '31-dekabr kuni uyingizga <b>Qorbobo</b> tashrif buyurishini xohlaysizmi?',
            'Pastdagi <b>"🎅 Qorbobo chaqirish"</b> tugmasini bosing va telefon raqamingizni qoldiring!',
          ].join('\n');

    await tgApi('sendMessage', {
      chat_id: chatId,
      text: greeting,
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  if (text === '🎅 Qorbobo chaqirish' || text === '/order') {
    await startOrderFlow(chatId, from);
    return;
  }

  if (text === '📋 Mening arizam' || text === '/my') {
    const myRequests = storage.getRequestsByTelegramId(key);
    if (myRequests.length === 0) {
      await tgApi('sendMessage', {
        chat_id: chatId,
        text: 'Sizda hali faol ariza yo‘q. Ariza qoldirish uchun <b>"🎅 Qorbobo chaqirish"</b> tugmasini bosing!',
        parse_mode: 'HTML',
        reply_markup: mainMenuKeyboard(),
      });
      return;
    }

    const latest = myRequests.slice(0, 3);
    const body = latest
      .map((r) => {
        const st = STATUS_LABELS[r.status] || r.status;
        return `<b>#${r.id}</b> — ${st}\n👤 ${escapeHtml(r.name)}\n📞 ${escapeHtml(r.phone)}`;
      })
      .join('\n\n');

    await tgApi('sendMessage', {
      chat_id: chatId,
      text: `📋 <b>Sizning arizalaringiz:</b>\n\n${body}`,
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  // Active order flow
  const session = sessions.get(key);
  if (!session) {
    await tgApi('sendMessage', {
      chat_id: chatId,
      text: '🎅 Qorbobo chaqirish uchun pastdagi <b>"🎅 Qorbobo chaqirish"</b> tugmasini bosing!',
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  if (session.step === 'name') {
    if (!text || text.length < 2) {
      await tgApi('sendMessage', {
        chat_id: chatId,
        text: 'Iltimos, ismingizni to‘g‘ri kiriting (kamida 2 ta harf):',
      });
      return;
    }
    session.data.name = text;
    session.step = 'phone';
    await tgApi('sendMessage', {
      chat_id: chatId,
      text: '📞 <b>2/2. Telefon raqamingizni yuboring:</b>\nPastdagi <b>"📱 Raqamni yuborish"</b> tugmasini bosing yoki raqamni yozib yuboring (masalan: <code>+998 90 123 45 67</code>).',
      parse_mode: 'HTML',
      reply_markup: cancelKeyboard([[{ text: '📱 Raqamni yuborish', request_contact: true }]]),
    });
    return;
  }

  if (session.step === 'phone') {
    let phone = '';
    if (msg.contact && msg.contact.phone_number) {
      phone = msg.contact.phone_number;
      if (!phone.startsWith('+')) phone = `+${phone}`;
    } else if (text) {
      phone = text;
    }

    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) {
      await tgApi('sendMessage', {
        chat_id: chatId,
        text: 'Iltimos, to‘g‘ri telefon raqam kiriting (masalan: +998 90 123 45 67) yoki "📱 Raqamni yuborish" tugmasini bosing:',
      });
      return;
    }

    session.data.phone = phone;
    session.step = 'confirm';
    const summary = [
      '✨ <b>Ma’lumotlarni tekshiring:</b>',
      '',
      `👤 <b>Ism:</b> ${escapeHtml(session.data.name)}`,
      `📞 <b>Telefon:</b> ${escapeHtml(session.data.phone)}`,
      '',
      'Hammasi to‘g‘rimi?',
    ].join('\n');

    await tgApi('sendMessage', {
      chat_id: chatId,
      text: summary,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '✅ Tasdiqlash va yuborish', callback_data: 'confirm_order' }],
          [
            { text: '🔄 Qayta kiritish', callback_data: 'start_order' },
            { text: '❌ Bekor qilish', callback_data: 'cancel_order' },
          ],
        ],
      },
    });
  }
}

async function handleCallbackQuery(cb) {
  const chatId = cb.message.chat.id;
  const key = String(chatId);
  const data = cb.data || '';

  if (data === 'start_order') {
    await tgApi('answerCallbackQuery', { callback_query_id: cb.id });
    await startOrderFlow(chatId, cb.from || {});
    return;
  }

  if (data === 'cancel_order') {
    sessions.delete(key);
    await tgApi('answerCallbackQuery', { callback_query_id: cb.id, text: 'Bekor qilindi' });
    await tgApi('sendMessage', {
      chat_id: chatId,
      text: '❌ Ariza bekor qilindi.',
      reply_markup: mainMenuKeyboard(),
    });
    return;
  }

  if (data === 'confirm_order') {
    const session = sessions.get(key);
    if (!session || session.step !== 'confirm') {
      await tgApi('answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Ariza muddati tugagan, qaytadan boshlang.',
        show_alert: true,
      });
      return;
    }

    const created = storage.createRequest(session.data);
    sessions.delete(key);

    await tgApi('answerCallbackQuery', { callback_query_id: cb.id, text: '✅ Arizangiz yuborildi!' });
    await tgApi('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: cb.message.message_id,
      reply_markup: { inline_keyboard: [] },
    }).catch(() => {});

    await tgApi('sendMessage', {
      chat_id: chatId,
      text: [
        `🎉 <b>Rahmat! Arizangiz (#${created.id}) muvaffaqiyatli qabul qilindi!</b>`,
        '',
        'Tez orada siz bilan bog‘lanamiz va <b>31-dekabr</b> kuni Qorbobo uyingizga tashrif buyuradi! 🎅🎄✨',
      ].join('\n'),
      parse_mode: 'HTML',
      reply_markup: mainMenuKeyboard(),
    });

    await notifyAdminsNewRequest(created);
    return;
  }

  if (data.startsWith('status:')) {
    if (!ADMIN_CHAT_IDS.includes(key)) {
      await tgApi('answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Faqat admin o‘zgartira oladi!',
        show_alert: true,
      });
      return;
    }

    const [, idStr, newStatus] = data.split(':');
    const updated = storage.updateRequest(idStr, { status: newStatus });
    if (!updated) {
      await tgApi('answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Ariza topilmadi',
        show_alert: true,
      });
      return;
    }

    await tgApi('answerCallbackQuery', {
      callback_query_id: cb.id,
      text: `Holat yangilandi: ${STATUS_LABELS[newStatus] || newStatus}`,
    });

    await tgApi('editMessageText', {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text: formatAdminCard(updated),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: adminStatusInlineKeyboard(updated.id),
    }).catch(() => {});

    await notifyCustomerStatus(updated);
  }
}

async function pollLoop() {
  while (isRunning) {
    try {
      const updates = await tgApi('getUpdates', {
        offset: pollOffset,
        timeout: 25,
        allowed_updates: ['message', 'callback_query'],
      });

      for (const update of updates) {
        pollOffset = update.update_id + 1;
        if (update.message) {
          await handleMessage(update.message);
        } else if (update.callback_query) {
          await handleCallbackQuery(update.callback_query);
        }
      }
    } catch (err) {
      console.error('Telegram polling xatosi:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function startBot() {
  if (!isConfigured()) {
    console.log('⚠️  BOT_TOKEN kiritilmagan. Telegram bot kutish rejimida (Admin Panel ishlayapti).');
    return;
  }

  try {
    const me = await tgApi('getMe');
    botUsername = me.username;
    isRunning = true;
    console.log(`🎅 Telegram bot ishga tushdi: @${botUsername}`);
    if (ADMIN_CHAT_IDS.length === 0) {
      console.log('ℹ️  ADMIN_CHAT_ID kiritilmagan. Botga /id yuborib o‘z ID raqamingizni bilib oling.');
    }
    pollLoop();
  } catch (err) {
    console.error('❌ Telegram botni ishga tushirib bo‘lmadi:', err.message);
  }
}

function stopBot() {
  isRunning = false;
}

module.exports = {
  startBot,
  stopBot,
  getBotInfo,
  notifyAdminsNewRequest,
  notifyCustomerStatus,
  broadcastMessage,
};
