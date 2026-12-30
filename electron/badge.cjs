// Chấm "Mark 5" ở góc trên bên trái màn hình: xám khi chưa dịch, sáng xanh khi đang dịch.
// Bấm chuột đi xuyên qua, không nhận bàn phím, không có trong Alt + Tab.
const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

const SIZE = { width: 116, height: 44 };
const STATES = new Set(['off', 'waiting', 'on', 'error']);

function createBadge(hidden) {
  const win = new BrowserWindow({
    ...SIZE,
    type: 'toolbar',
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  let state = 'off';
  const paint = () => {
    if (!win.isDestroyed()) void win.webContents.executeJavaScript(`document.body.className = '${state}'`).catch(() => {});
  };
  const place = () => {
    const { x, y } = screen.getPrimaryDisplay().workArea;
    if (!win.isDestroyed()) win.setBounds({ x, y, ...SIZE });
  };
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.setContentProtection(hidden);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('did-finish-load', paint);
  win.once('ready-to-show', () => {
    place();
    win.showInactive();
  });
  screen.on('display-metrics-changed', place);
  win.on('closed', () => screen.off('display-metrics-changed', place));
  win.loadFile(path.join(__dirname, 'badge.html')).catch(() => {}); // đóng app trong lúc đang tải

  return {
    set(next) {
      if (!STATES.has(next) || next === state) return;
      state = next;
      paint();
    },
    hideFromCapture: (value) => win.setContentProtection(value),
    close: () => {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

module.exports = { createBadge };
