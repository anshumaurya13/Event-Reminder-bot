// main.js
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const schedule = require('node-schedule');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const REMINDERS_FILE = path.join(__dirname, 'reminders.json');
const AUTH_DIR = path.join(__dirname, '.wwebjs_auth', 'session', 'Default');

// Utility: load/save reminders
function loadReminders() {
  try {
    if (fs.existsSync(REMINDERS_FILE)) {
      return JSON.parse(fs.readFileSync(REMINDERS_FILE, 'utf8'));
    }
  } catch (e) { console.error('Load reminders error', e); }
  return [];
}
function saveReminders(list) {
  fs.writeFileSync(REMINDERS_FILE, JSON.stringify(list, null, 2));
}

// Auto-clean locked files that cause LocalAuth unlink errors
function tryCleanAuthLocks() {
  try {
    if (!fs.existsSync(AUTH_DIR)) return;
    const files = fs.readdirSync(AUTH_DIR);
    for (const f of files) {
      if (f.toLowerCase().includes('cookies-journal') || f.toLowerCase().includes('chrome_debug')) {
        const p = path.join(AUTH_DIR, f);
        try { fs.unlinkSync(p); console.log('Deleted lock file', p); }
        catch (err) { console.log('Could not delete', p, err.message); }
      }
    }
  } catch (e) {
    console.log('Auth cleanup error', e.message);
  }
}

let mainWindow;
let client;
let scheduledJobs = {}; // id -> job refs
let reminders = loadReminders();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 720,
    height: 720,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow.loadFile('index.html');
  // mainWindow.webContents.openDevTools(); // uncomment for debugging
}

// Send logs to renderer
function sendLog(text) {
  console.log(text);
  if (mainWindow) mainWindow.webContents.send('bot-log', text);
}

// Initialize WhatsApp client (LocalAuth to persist session)
async function initWhatsAppClient(headless = true) {
  tryCleanAuthLocks();

  client = new Client({
    authStrategy: new LocalAuth({
      clientId: 'default'
    }),
    puppeteer: {
      headless: headless,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage'
      ]
    }
  });

  client.on('qr', (qr) => {
    // send QR event to renderer and also print ASCII in terminal
    sendLog('⚡ QR received - scan with WhatsApp (Linked Devices → Link a device).');
    qrcode.generate(qr, { small: true });
    if (mainWindow) mainWindow.webContents.send('qr', qr);
  });

  client.on('authenticated', () => {
    sendLog('🔐 Authenticated - session saved (LocalAuth).');
  });

  client.on('auth_failure', (msg) => {
    sendLog('❌ Auth failure: ' + msg);
  });

  client.on('ready', () => {
    sendLog('✅ WhatsApp Bot is ready!');
    // once ready, restore scheduled reminders
    restoreScheduledReminders();
  });

  client.on('disconnected', (reason) => {
    sendLog('⚠️ WhatsApp disconnected: ' + reason);
  });

  client.on('message', msg => {
    // a simple handler to respond to basic checks
    const lc = String(msg.body || '').trim().toLowerCase();
    if (lc === '!ping') msg.reply('pong');
    if (lc === '!status') msg.reply('Bot is up ✅');
    // NOTE: commands from chat are optional; GUI used to schedule primarily
  });

  await client.initialize();
}

// Helpers: convert target selection to chatId
function resolveTargetId(target, callback) {
  // target: {type: 'me'|'number'|'group', value: string}
  if (target.type === 'me') {
    // attempt to use client's own id
    const id = client.info && client.info.wid ? client.info.wid._serialized : null;
    callback(id);
  } else if (target.type === 'number') {
    let raw = target.value.replace(/\D/g, '');
    if (!raw) return callback(null);
    // whatsapp id format for phone: number@c.us
    callback(`${raw}@c.us`);
  } else if (target.type === 'group') {
    // user must input full group id like 12345-123456@g.us OR we attempt to find group by name (best-effort)
    const val = target.value.trim();
    if (val.includes('@g.us')) return callback(val);
    // try to find by group subject
    client.getChats().then(chats => {
      const g = chats.find(c => c.isGroup && c.formattedTitle === val);
      callback(g ? g.id._serialized : null);
    }).catch(() => callback(null));
  } else callback(null);
}

function scheduleSingleReminder(r) {
  // r: {id, text, datetimeISO, preAlert: 'none'|'5'|'10'|'both', target: {type,value}}
  try {
    const dt = new Date(r.datetimeISO);
    if (isNaN(dt)) { sendLog('Invalid date for reminder ' + r.id); return; }

    // main job
    const mainJob = schedule.scheduleJob(dt, async () => {
      resolveTargetId(r.target, async (chatId) => {
        if (!chatId) { sendLog('Could not resolve chatId for reminder ' + r.id); return; }
        try {
          await client.sendMessage(chatId, `⏰ Reminder: ${r.text}`);
          sendLog(`✅ Sent main reminder (${r.text}) to ${chatId}`);
        } catch (err) {
          sendLog('Send main reminder error: ' + err.message);
        }
      });
    });
    scheduledJobs[`${r.id}-main`] = mainJob;

    // pre-alerts
    if (r.preAlert === '5' || r.preAlert === 'both') {
      const pre5 = new Date(dt.getTime() - 5 * 60000);
      if (pre5 > new Date()) {
        const job5 = schedule.scheduleJob(pre5, async () => {
          resolveTargetId(r.target, async (chatId) => {
            if (!chatId) { sendLog('Could not resolve chatId for reminder ' + r.id); return; }
            try {
              await client.sendMessage(chatId, `⚠️ Upcoming in 5 min: ${r.text}`);
              sendLog(`✅ Sent 5-min pre-alert (${r.text}) to ${chatId}`);
            } catch (err) { sendLog('Send pre5 error: ' + err.message); }
          });
        });
        scheduledJobs[`${r.id}-5`] = job5;
      }
    }
    if (r.preAlert === '10' || r.preAlert === 'both') {
      const pre10 = new Date(dt.getTime() - 10 * 60000);
      if (pre10 > new Date()) {
        const job10 = schedule.scheduleJob(pre10, async () => {
          resolveTargetId(r.target, async (chatId) => {
            if (!chatId) { sendLog('Could not resolve chatId for reminder ' + r.id); return; }
            try {
              await client.sendMessage(chatId, `⚠️ Upcoming in 10 min: ${r.text}`);
              sendLog(`✅ Sent 10-min pre-alert (${r.text}) to ${chatId}`);
            } catch (err) { sendLog('Send pre10 error: ' + err.message); }
          });
        });
        scheduledJobs[`${r.id}-10`] = job10;
      }
    }

    sendLog(`Scheduled reminder id=${r.id} for ${r.datetimeISO}`);
  } catch (e) {
    sendLog('Schedule error: ' + e.message);
  }
}

function restoreScheduledReminders() {
  // unschedule old
  Object.values(scheduledJobs).forEach(j => j && j.cancel && j.cancel());
  scheduledJobs = {};

  reminders = loadReminders();
  reminders.forEach(r => {
    // only schedule future reminders
    if (new Date(r.datetimeISO) > new Date()) scheduleSingleReminder(r);
  });
  if (mainWindow) mainWindow.webContents.send('reminders-updated', reminders);
}

// IPC handlers
ipcMain.on('start-bot', async (ev, headlessFlag) => {
  if (client) { sendLog('Bot already started'); return; }
  try {
    await initWhatsAppClient(headlessFlag !== false); // default true (headless)
  } catch (err) {
    sendLog('Init bot error: ' + err.message);
  }
});

ipcMain.on('set-reminder', (ev, data) => {
  // data: {text, date, time, preAlert, target}
  const id = 'r_' + Date.now();
  const iso = new Date(`${data.date}T${data.time}:00`).toISOString();
  const entry = {
    id,
    text: data.text,
    datetimeISO: iso,
    preAlert: data.preAlert,
    target: data.target // {type:'me'|'number'|'group', value: string}
  };
  reminders.push(entry);
  saveReminders(reminders);
  scheduleSingleReminder(entry);
  sendLog('✅ Reminder saved: ' + data.text + ' at ' + iso);
  mainWindow.webContents.send('reminders-updated', reminders);
});

ipcMain.on('set-demo', (ev) => {
  const id = 'demo_' + Date.now();
  const dt = new Date(Date.now() + 2 * 60000).toISOString();
  const entry = { id, text: 'Demo Reminder Triggered!', datetimeISO: dt, preAlert: 'none', target: { type: 'me', value: '' } };
  reminders.push(entry);
  saveReminders(reminders);
  scheduleSingleReminder(entry);
  sendLog('✅ Demo reminder scheduled (2 min)');
  mainWindow.webContents.send('reminders-updated', reminders);
});

ipcMain.on('delete-reminder', (ev, id) => {
  // cancel jobs
  ['-10','-5','-main'].forEach(suffix => {
    const key = `${id}${suffix}`;
    if (scheduledJobs[key]) {
      scheduledJobs[key].cancel();
      delete scheduledJobs[key];
    }
  });
  reminders = reminders.filter(r => r.id !== id);
  saveReminders(reminders);
  sendLog('Deleted reminder ' + id);
  mainWindow.webContents.send('reminders-updated', reminders);
});

ipcMain.on('reset-session', (ev) => {
  try {
    // kill client and delete auth dir
    if (client) {
      try { client.destroy(); } catch(e) {}
      client = null;
    }
    // delete .wwebjs_auth folder
    const authRoot = path.join(__dirname, '.wwebjs_auth');
    if (fs.existsSync(authRoot)) {
      fs.rmSync(authRoot, { recursive: true, force: true });
      sendLog('🔁 Session folder deleted (reset). Restart app and scan QR.');
      mainWindow.webContents.send('session-reset', true);
    } else mainWindow.webContents.send('session-reset', false);
  } catch (err) {
    sendLog('Reset session error: ' + err.message);
    mainWindow.webContents.send('session-reset', false);
  }
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  try { if (client) client.destroy(); } catch (e) {}
  if (process.platform !== 'darwin') app.quit();
});
