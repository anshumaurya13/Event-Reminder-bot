// renderer.js
const { ipcRenderer } = require('electron');

const startBtn = document.getElementById('startBot');
const resetBtn = document.getElementById('resetSession');
const setBtn = document.getElementById('setReminder');
const demoBtn = document.getElementById('demoReminder');

const botStatus = document.getElementById('botStatus');
const logs = document.getElementById('logs');
const remindersList = document.getElementById('remindersList');

startBtn.addEventListener('click', () => {
  ipcRenderer.send('start-bot', false); // headless = false to see browser (optional)
  botStatus.innerText = 'Starting...';
});

resetBtn.addEventListener('click', () => {
  if (!confirm('This will delete saved WhatsApp session and require re-scan. Continue?')) return;
  ipcRenderer.send('reset-session');
});

setBtn.addEventListener('click', () => {
  const text = document.getElementById('eventText').value.trim();
  const date = document.getElementById('eventDate').value;
  const time = document.getElementById('eventTime').value;
  const preAlert = document.getElementById('preAlert').value;
  const targetType = document.getElementById('targetType').value;
  const targetValue = document.getElementById('targetValue').value.trim();

  if (!text || !date || !time) {
    alert('Fill event, date and time.');
    return;
  }

  const target = { type: targetType, value: targetValue };
  ipcRenderer.send('set-reminder', { text, date, time, preAlert, target });
  appendLog('UI: Reminder requested: ' + text + ' @ ' + date + ' ' + time);
});

demoBtn.addEventListener('click', () => {
  ipcRenderer.send('set-demo');
  appendLog('UI: Demo reminder requested');
});

ipcRenderer.on('bot-log', (ev, message) => {
  appendLog(message);
  if (message.includes('ready')) botStatus.innerText = 'Ready';
});

ipcRenderer.on('qr', (ev, qr) => {
  appendLog('📸 QR Received - scan from WhatsApp (Linked Devices → Link a device).');
  botStatus.innerText = 'QR received - scan on phone';
});

ipcRenderer.on('reminders-updated', (ev, list) => {
  renderReminders(list || []);
});

ipcRenderer.on('session-reset', (ev, ok) => {
  if (ok) appendLog('Session reset complete. Restart app and press Start Bot to scan QR.');
  else appendLog('Session reset could not be completed.');
});

function appendLog(msg) {
  const now = new Date().toLocaleTimeString();
  logs.innerHTML = `[${now}] ${escapeHtml(String(msg))}\n` + logs.innerHTML;
}

function renderReminders(list) {
  remindersList.innerHTML = '';
  if (!list.length) {
    remindersList.innerHTML = '<div class="small">No reminders scheduled</div>';
    return;
  }
  list.forEach(r => {
    const row = document.createElement('div');
    row.className = 'rem-row';
    const left = document.createElement('div');
    left.innerHTML = `<div><strong>${escapeHtml(r.text)}</strong></div><div class="small">${new Date(r.datetimeISO).toLocaleString()}</div><div class="small">Pre-alert: ${r.preAlert}</div><div class="small">Target: ${r.target.type} ${escapeHtml(r.target.value||'')}</div>`;
    const right = document.createElement('div');
    const del = document.createElement('button');
    del.innerText = 'Delete';
    del.className = '';
    del.style.background = '#e74c3c';
    del.style.color = '#fff';
    del.style.border = 'none';
    del.style.padding = '6px 8px';
    del.style.borderRadius = '6px';
    del.onclick = () => {
      if (!confirm('Delete this reminder?')) return;
      ipcRenderer.send('delete-reminder', r.id);
    };
    right.appendChild(del);
    row.appendChild(left);
    row.appendChild(right);
    remindersList.appendChild(row);
  });
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (m) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
