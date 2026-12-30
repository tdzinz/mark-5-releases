const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, protocol, safeStorage, session, shell } =
  require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createBadge } = require('./badge.cjs');
const { createPeek } = require('./peek.cjs');
const { createUpdater } = require('./updater.cjs');
const { win32 } = require('./win32.cjs');

const ORIGIN = 'app://mark5';
const DIST = path.join(__dirname, '..', 'dist');
// Phím đầu tiên chưa bị chương trình khác giữ sẽ được dùng
const HOTKEYS = ['Ctrl+Alt+M', 'Ctrl+Alt+T', 'Ctrl+Alt+F9'];
const RUN_HOTKEYS = ['Ctrl+Alt+B', 'Ctrl+Alt+D', 'Ctrl+Alt+F10'];
const FULL_SIZE = [1240, 760];
const COMPACT_SIZE = [430, 600];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  'media-src blob:',
  "connect-src 'self' https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com",
].join('; ');

let win = null;
let hotkey = '';
let runHotkey = '';
let badge = null;
let updater = null;
let onTopTimer = null;
const peek = createPeek(() => win);

const keyFile = () => path.join(app.getPath('userData'), 'api-key.bin');
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const logFile = () => path.join(app.getPath('userData'), 'ket-noi.log');
const LOG_LIMIT = 1_000_000;
const callDir = () => path.join(app.getPath('documents'), 'Mark 5');
const CALL_ID = /^\d{4}-\d{2}-\d{2}_\d{6}$/;
const RECORDING_NAME = /^\d{4}-\d{2}-\d{2}_\d{6}_\d{6}_(toi|khach)\.webm$/;
const fromApp = (url) => typeof url === 'string' && (url === ORIGIN || url.startsWith(`${ORIGIN}/`));

// localStorage, micro và AudioWorklet cần một địa chỉ cố định và an toàn, file:// không đáp ứng được
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function serveApp(request) {
  const { pathname } = new URL(request.url);
  const file = path.join(DIST, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file)) {
    return new Response('Not found', { status: 404 });
  }
  return new Response(fs.readFileSync(file), {
    headers: {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Security-Policy': CSP,
    },
  });
}

/** Nhật ký kết nối để dò lỗi; quá 1 MB thì cất làm bản cũ và viết file mới. */
let logQueue = Promise.resolve();
const writeLog = (line) => (logQueue = logQueue.then(() => appendLog(line)).catch(() => undefined));

/** Dòng do lớp Electron tự ghi, cùng kiểu với các dòng từ giao diện. */
const logApp = (text) => writeLog(`${new Date().toLocaleTimeString('en-GB')} app   ${text}`);

async function appendLog(line) {
  const size = await fs.promises.stat(logFile()).then((s) => s.size, () => 0);
  if (size > LOG_LIMIT) await fs.promises.rename(logFile(), `${logFile()}.cu`);
  const day = new Date().toLocaleDateString('en-CA');
  await fs.promises.appendFile(logFile(), `${day} ${String(line).replace(/[\r\n]+/g, ' ').slice(0, 500)}\n`, 'utf8');
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    return {}; // lần đầu mở, hoặc file hỏng thì dùng mặc định
  }
}

/** Mặc định ẩn khỏi chia sẻ màn hình: khách không thấy phụ đề và ghi chú. */
const isHiddenFromCapture = () => readSettings().hideFromCapture !== false;

function callPath(name, pattern) {
  if (!pattern.test(name)) throw new Error('Tên file không hợp lệ');
  fs.mkdirSync(callDir(), { recursive: true });
  return path.join(callDir(), name);
}

/** Bỏ dấu và chữ hoa để gõ "bao gia" vẫn tìm ra "Báo giá". */
const plain = (text) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

async function listCalls(query) {
  const wanted = plain(String(query ?? '').trim());
  const names = await fs.promises.readdir(callDir()).catch(() => []);
  const ids = names
    .filter((name) => name.endsWith('.json') && CALL_ID.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort()
    .reverse();
  const calls = await Promise.all(
    ids.map(async (id) => {
      try {
        const base = path.join(callDir(), id);
        const call = JSON.parse(await fs.promises.readFile(`${base}.json`, 'utf8'));
        let match = '';
        if (wanted) {
          const text = await fs.promises.readFile(`${base}.txt`, 'utf8').catch(() => '');
          match = text.split(/\r?\n/).find((line) => plain(line).includes(wanted))?.trim() ?? '';
          if (!match) return null;
        }
        const first = call.turns.find((turn) => turn.sourceText);
        return {
          id,
          startedAt: call.startedAt,
          endedAt: call.turns.at(-1)?.updatedAt ?? call.startedAt,
          title: call.notes?.title || first?.sourceText.slice(0, 90) || 'Cuộc gọi không có lời',
          turnCount: call.turns.length,
          hasNotes: Boolean(call.notes),
          hasRecording: Boolean(call.recordings?.length),
          match: match.slice(0, 160),
        };
      } catch {
        return null; // một file hỏng không được làm mất cả danh sách
      }
    })
  );
  return calls.filter(Boolean);
}

// Giữ phím để nói: chỉ hỏi Windows đúng một phím đang nhấn hay không, không đọc phím nào khác
const TALK_KEYS = { 'right-ctrl': 0xa3, 'right-alt': 0xa5, f8: 0x77 };
let talkTimer = null;

function watchTalkKey(name) {
  clearInterval(talkTimer);
  talkTimer = null;
  const code = TALK_KEYS[name];
  if (!code) return;
  const { keyState } = win32();
  let held = false;
  talkTimer = setInterval(() => {
    const now = (keyState(code) & 0x8000) !== 0;
    if (now === held) return;
    held = now;
    win?.webContents.send('talk-key', held);
  }, 25);
}

// Nghe riêng một chương trình: chạy ở tiến trình phụ, có lỗi cũng không kéo sập app
const EXE_NAME = /^[^<>:"/\\|?*]{1,120}\.exe$/i;
const audioHelper = () =>
  path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'native'), 'app-audio.exe');
let appAudio = null;
let appAudioCount = 0;

function listAudioApps() {
  return new Promise((resolve, reject) => {
    execFile(audioHelper(), ['list'], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      if (error) return reject(error);
      try {
        resolve(JSON.parse(stdout));
      } catch (invalid) {
        reject(invalid);
      }
    });
  });
}

/** Mỗi chương trình đang có cửa sổ: hình thu nhỏ, biểu tượng, tên các cửa sổ. Chỉ dùng để vẽ bảng chọn. */
async function listAppWindows() {
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true,
  });
  const apps = new Map();
  for (const source of sources) {
    const exe = win32().exeOf(Number(source.id.split(':')[1]));
    if (!exe) continue;
    const known = apps.get(exe);
    if (known) known.titles.push(source.name);
    else {
      apps.set(exe, {
        exe,
        titles: [source.name],
        picture: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL(),
        icon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : '',
      });
    }
  }
  return [...apps.values()];
}

// Độ lớn tiếng của từng chương trình, chỉ đo trong lúc bảng chọn đang mở
let meter = null;

function watchAppMeter(on) {
  meter?.kill();
  meter = null;
  if (!on) return;
  const child = spawn(audioHelper(), ['meter'], { windowsHide: true });
  meter = child;
  let line = '';
  child.stdout.setEncoding('utf8').on('data', (text) => {
    const lines = (line + text).split(/\r?\n/);
    line = lines.pop();
    if (meter === child && lines.length > 0) win?.webContents.send('app-meter', JSON.parse(lines.at(-1)));
  });
  child.stdin.on('error', () => {});
  child.on('error', () => {});
}

function stopAppAudio(id) {
  if (!appAudio || (id !== undefined && id !== appAudio.id)) return;
  const { child } = appAudio;
  appAudio = null;
  child.kill();
}

function startAppAudio(exe) {
  if (!EXE_NAME.test(exe)) throw new Error('Tên chương trình không hợp lệ');
  stopAppAudio();
  const child = spawn(audioHelper(), ['listen', exe], { windowsHide: true });
  const current = { id: ++appAudioCount, child };
  appAudio = current;
  const send = (event) => {
    if (appAudio === current) win?.webContents.send('app-audio', current.id, event);
  };
  const end = () => {
    send({ type: 'end' });
    stopAppAudio(current.id);
  };
  let failures = 0;
  let line = '';
  child.stdout.on('data', (bytes) => {
    failures = 0;
    send({ type: 'sound', bytes });
  });
  child.stderr.setEncoding('utf8').on('data', (text) => {
    const lines = (line + text).split(/\r?\n/);
    line = lines.pop();
    for (const entry of lines) {
      const open = /^open (\d+)$/.exec(entry);
      if (open) send({ type: 'open', count: Number(open[1]) });
      else if (entry.startsWith('mic ')) send({ type: 'mic', apps: JSON.parse(entry.slice(4)) });
      else if (entry.startsWith('error') && ++failures >= 3) end(); // Windows không cho nghe chương trình này
    }
  });
  child.stdin.on('error', () => {});
  child.on('error', end);
  child.on('exit', end);
  return current.id;
}

function setupPermissions() {
  const allowed = new Set(['media', 'display-capture', 'speaker-selection']);
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowed.has(permission) && fromApp(contents.getURL()))
  );
  defaultSession.setPermissionCheckHandler(
    (_contents, permission, origin) => allowed.has(permission) && fromApp(origin)
  );
  // Lấy tiếng đang phát ra loa mặc định: nghe được khách từ Zoom, Teams, Meet mà không cần mic ảo thứ hai.
  // Trình duyệt bắt buộc kèm một nguồn hình: đưa khung của chính app để khỏi chụp màn hình,
  // vừa nhanh hơn vừa không bị kẹt khi Windows chậm trả hình. Giao diện tắt hình ngay khi nhận.
  defaultSession.setDisplayMediaRequestHandler((request, callback) =>
    callback(fromApp(request.frame?.url) ? { video: request.frame, audio: 'loopback' } : {})
  );
}

function handle(channel, listener) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!fromApp(event.senderFrame?.url)) throw new Error('Nguồn gọi không hợp lệ');
    return listener(...args);
  });
}

function setupIpc() {
  handle('key:load', () => {
    try {
      return safeStorage.decryptString(fs.readFileSync(keyFile()));
    } catch {
      return ''; // chưa lưu, hoặc file được mã hóa bởi tài khoản Windows khác
    }
  });
  handle('key:save', (key) => {
    if (key) fs.writeFileSync(keyFile(), safeStorage.encryptString(String(key)));
    else fs.rmSync(keyFile(), { force: true });
  });
  handle('calls:save', (id, call, text) => {
    const base = callPath(id, CALL_ID);
    // Ghi ra file tạm rồi đổi tên: mất điện giữa chừng vẫn còn bản trước
    for (const [file, content] of [
      [`${base}.json`, JSON.stringify(call)],
      [`${base}.txt`, `\uFEFF${text}`],
    ]) {
      fs.writeFileSync(`${file}.tmp`, content, 'utf8');
      fs.renameSync(`${file}.tmp`, file);
    }
  });
  handle('calls:list', listCalls);
  handle('calls:read', async (id) =>
    JSON.parse(await fs.promises.readFile(`${callPath(id, CALL_ID)}.json`, 'utf8'))
  );
  handle('calls:trash', async (id) => {
    callPath(id, CALL_ID);
    for (const name of fs.readdirSync(callDir())) {
      if (name.startsWith(`${id}.`) || name.startsWith(`${id}_`)) {
        await shell.trashItem(path.join(callDir(), name));
      }
    }
  });
  handle('calls:open-folder', async () => {
    fs.mkdirSync(callDir(), { recursive: true });
    await shell.openPath(callDir());
  });
  handle('recording:append', (name, bytes) =>
    fs.promises.appendFile(callPath(name, RECORDING_NAME), bytes)
  );
  handle('recording:read', (name) => fs.promises.readFile(callPath(name, RECORDING_NAME)));
  handle('export:save', async (name, bytes) => {
    const extension = path.extname(name).slice(1);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), name.replace(/[<>:"/\\|?*]/g, ' ')),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (canceled || !filePath) return false;
    await fs.promises.writeFile(filePath, bytes);
    shell.showItemInFolder(filePath);
    return true;
  });
  handle('capture:get', isHiddenFromCapture);
  handle('capture:set', (hidden) => {
    fs.writeFileSync(
      settingsFile(),
      JSON.stringify({ ...readSettings(), hideFromCapture: Boolean(hidden) })
    );
    win.setContentProtection(Boolean(hidden));
    badge?.hideFromCapture(Boolean(hidden));
  });
  handle('talk-key:watch', watchTalkKey);
  handle('peek-key:watch', peek.watch);
  handle('app-windows:list', listAppWindows);
  handle('app-meter:watch', watchAppMeter);
  handle('app-audio:list', listAudioApps);
  handle('app-audio:start', startAppAudio);
  handle('app-audio:stop', stopAppAudio);
  handle('window:compact', (on) => {
    if (win.isMaximized()) win.unmaximize();
    clearInterval(onTopTimer);
    // Mức mặc định không có tác dụng trên một số bản Windows 11
    const keepOnTop = () => {
      if (!win || win.isAlwaysOnTop() === Boolean(on)) return;
      win.setAlwaysOnTop(!on); // Electron bỏ qua nếu tưởng đang đúng trạng thái, nên đổi hẳn một lượt
      win.setAlwaysOnTop(Boolean(on), 'pop-up-menu');
    };
    keepOnTop();
    // Windows hoặc chương trình khác đôi khi gỡ trạng thái nổi, nên kiểm tra lại mỗi giây
    if (on) onTopTimer = setInterval(keepOnTop, 1000);
    win.setSize(...(on ? COMPACT_SIZE : FULL_SIZE));
  });
  handle('log:write', writeLog);
  handle('hotkey:get', () => hotkey);
  handle('run-hotkey:get', () => runHotkey);
  handle('badge:set', (state) => {
    badge?.set(state);
    updater.setBusy(state === 'on' || state === 'waiting');
  });
  handle('update:get', updater.get);
  handle('update:check', updater.check);
  handle('update:install', updater.install);
}

function createWindow() {
  win = new BrowserWindow({
    width: FULL_SIZE[0],
    height: FULL_SIZE[1],
    minWidth: 380,
    minHeight: 420,
    backgroundColor: '#111214',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false, // vẫn dịch đều khi cửa sổ họp che mất app
    },
  });
  win.setContentProtection(isHiddenFromCapture());
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!fromApp(url)) event.preventDefault();
  });
  win.webContents.on('did-start-loading', () => watchAppMeter(false));
  win.on('close', () => peek.stop());
  badge = createBadge(isHiddenFromCapture());
  win.on('closed', () => {
    badge?.close(); // còn cửa sổ này thì app không tự thoát
    badge = null;
    win = null;
  });
  void win.loadURL(`${ORIGIN}/`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    clearInterval(talkTimer);
    clearInterval(onTopTimer);
    peek.stop();
    updater?.stop();
    watchAppMeter(false);
    stopAppAudio();
    globalShortcut.unregisterAll();
  });
  void app.whenReady().then(() => {
    protocol.handle('app', serveApp);
    setupPermissions();
    updater = createUpdater({ send: (state) => win?.webContents.send('update', state), log: logApp });
    setupIpc();
    hotkey =
      HOTKEYS.find((key) => globalShortcut.register(key, () => win?.webContents.send('toggle-mute'))) ?? '';
    // Lấy tiếng khách cần một thao tác thật của người dùng, nên báo phím này như một cú bấm
    const toggleRun = () =>
      void win?.webContents.executeJavaScript("window.dispatchEvent(new Event('mark5-toggle-run'))", true).catch(() => {});
    runHotkey = RUN_HOTKEYS.find((key) => globalShortcut.register(key, toggleRun)) ?? '';
    createWindow();
    updater.start();
  });
}
