// Tự cập nhật từ kho phát hành trên GitHub.
// Chỉ nhận bản có chữ ký khớp khóa của chủ app: chiếm được tài khoản GitHub cũng không đẩy được bản giả.
// Đang dịch thì không kiểm tra, không tải, không cài.
const { app } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/** Nội dung được ký; scripts/phat-hanh.mjs phải ghép đúng như vậy. */
const signedText = ({ version, files }) => [version, files[0].sha512, files[0].size].join('\n');

function isGenuine(info, publicKey) {
  try {
    // Bộ cài của Mark 5 luôn là một file; danh sách khác đi là có người sửa
    if (info.files.length !== 1 || info.packages) return false;
    return crypto.verify(null, Buffer.from(signedText(info)), publicKey, Buffer.from(info.mark5Signature, 'base64'));
  } catch {
    return false;
  }
}

function createUpdater({ send, log }) {
  const publicKey = fs.readFileSync(path.join(__dirname, 'update-key.pub'), 'utf8');
  let state = { phase: app.isPackaged ? 'idle' : 'off', current: app.getVersion(), version: '', notes: '' };
  let busy = false;
  let waiting = false; // tới lượt kiểm tra nhưng đang dịch
  let download = null;
  let running = null;
  let timer = null;
  let library = null;

  const set = (changes) => {
    state = { ...state, ...changes };
    send(state);
  };

  function load() {
    if (library) return library;
    const { autoUpdater, CancellationToken } = require('electron-updater');
    autoUpdater.autoDownload = false; // kiểm chữ ký xong mới tải
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = null;
    autoUpdater.on('error', () => {}); // lỗi được xử lý ở chỗ gọi
    library = { autoUpdater, CancellationToken };
    return library;
  }

  async function run() {
    const { autoUpdater, CancellationToken } = load();
    try {
      set({ phase: 'checking' });
      const found = await autoUpdater.checkForUpdates();
      if (!found?.isUpdateAvailable) return set({ phase: 'latest' });
      const info = found.updateInfo;
      if (!isGenuine(info, publicKey)) {
        log(`cap nhat: tu choi ban ${info.version}, chu ky khong khop`);
        return set({ phase: 'refused' });
      }
      if (busy) {
        waiting = true;
        return set({ phase: 'idle' });
      }
      set({ phase: 'downloading', version: info.version });
      download = new CancellationToken();
      await autoUpdater.downloadUpdate(download);
      log(`cap nhat: da tai ban ${info.version}`);
      set({ phase: 'ready', version: info.version, notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '' });
    } catch (error) {
      if (download?.cancelled) return set({ phase: 'idle' }); // setBusy đã hẹn tải lại
      log(`cap nhat: loi ${String(error?.message ?? error).split('\n')[0].slice(0, 200)}`);
      set({ phase: 'error' });
    } finally {
      download = null;
    }
  }

  function check() {
    if (state.phase === 'off' || state.phase === 'ready') return state;
    if (busy) waiting = true;
    else running ??= run().finally(() => (running = null));
    return state;
  }

  return {
    get: () => state,
    check,
    start() {
      if (state.phase === 'off') return;
      setTimeout(check, FIRST_CHECK_MS);
      timer = setInterval(check, CHECK_EVERY_MS);
    },
    stop: () => clearInterval(timer),
    /** Đang dịch hay không. Bắt đầu dịch thì ngừng tải để dành mạng cho cuộc gọi. */
    setBusy(value) {
      if (busy === value) return;
      busy = value;
      if (busy) {
        if (!download) return;
        waiting = true;
        download.cancel();
      } else if (waiting) {
        waiting = false;
        void Promise.resolve(running).then(check);
      }
    },
    install() {
      if (busy || state.phase !== 'ready') return false;
      log(`cap nhat: cai ban ${state.version}`);
      setImmediate(() => load().autoUpdater.quitAndInstall(true, true));
      return true;
    },
  };
}

module.exports = { createUpdater, isGenuine, signedText };
