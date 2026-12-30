// Giữ một phím để xem nhanh Mark 5 ở 1/4 bên trái, thả ra thì ẩn.
// Cửa sổ đang phóng to phía trước được thu vừa khít 3/4 còn lại, thả ra thì về đúng như cũ.
const { globalShortcut } = require('electron');
const { win32 } = require('./win32.cjs');

const KEYS = {
  f9: { code: 0x78, accelerator: 'F9' },
  f8: { code: 0x77, accelerator: 'F8' },
  backquote: { code: 0xc0, accelerator: '`' },
};
// Ctrl trái, Alt trái, Shift, Windows: đang bấm tổ hợp của chương trình khác.
// Ctrl phải và Alt phải là phím nói nên vẫn cho: vừa xem vừa nói được.
const LEFT_CTRL = 0xa2;
const RIGHT_ALT = 0xa5; // vài kiểu bàn phím tự gửi kèm Ctrl trái
const OTHER_COMBO = [LEFT_CTRL, 0xa4, 0x10, 0x5b];
const MIN_WIDTH = 380;
const SW = { normal: 1, minimized: 2, maximized: 3, showNoActivate: 4, minimizeNoActivate: 7 };
const RESTORE_TO_MAXIMIZED = 2;
const KEEP = { size: 0x1, move: 0x2, order: 0x4, focus: 0x10, ownerOrder: 0x200 };
const WS_CAPTION = 0x00c00000;
// Nổi lên trên bằng lệnh của Windows: setAlwaysOnTop của Electron nhớ trạng thái riêng, lần gọi sau có thể bị bỏ qua
const TOPMOST = -1;
const NOT_TOPMOST = -2;

const same = (a, b) => a.l === b.l && a.t === b.t && a.r === b.r && a.b === b.b;

/** Đặt phần nhìn thấy của cửa sổ vào đúng ô, không giành con trỏ đang gõ. */
function fit(hwnd, saved, box) {
  const os = win32();
  if (!os.setPlacement(hwnd, { ...saved, flags: 0, showCmd: SW.showNoActivate, normal: box })) return false;
  const rect = os.rect(hwnd);
  const frame = os.frame(hwnd);
  const x = box.l - (frame.l - rect.l);
  const y = box.t - (frame.t - rect.t);
  const width = box.r + (rect.r - frame.r) - x;
  const height = box.b + (rect.b - frame.b) - y;
  os.setPos(hwnd, 0, x, y, width, height, KEEP.order | KEEP.focus | KEEP.ownerOrder);
  return true;
}

/** Đổi thứ tự trên dưới, giữ nguyên chỗ và không giành con trỏ đang gõ. */
const restack = (hwnd, after) =>
  win32().setPos(hwnd, after, 0, 0, 0, 0, KEEP.move | KEEP.size | KEEP.focus | KEEP.ownerOrder);

function createPeek(getWindow) {
  let timer = null;
  let accelerator = '';
  let shown = null;

  /** Chỉ thu cửa sổ đang phóng to; cửa sổ nhỏ hoặc toàn màn hình thì để yên. */
  function push(hwnd, box) {
    const os = win32();
    const saved = hwnd && os.placement(hwnd);
    if (!saved || saved.showCmd !== SW.maximized || (os.style(hwnd, -16) & WS_CAPTION) !== WS_CAPTION) return null;
    return fit(hwnd, saved, box) ? { hwnd, saved, rect: os.rect(hwnd) } : null;
  }

  function putBack({ hwnd, saved, rect }) {
    const os = win32();
    // Người dùng đã tự đóng, thu nhỏ hoặc kéo nó đi thì thôi
    if (!os.isWindow(hwnd) || os.placement(hwnd)?.showCmd !== SW.normal || !same(os.rect(hwnd), rect)) return;
    os.setPlacement(hwnd, saved);
  }

  function show() {
    const win = getWindow();
    if (!win || shown) return;
    const os = win32();
    const own = Number(win.getNativeWindowHandle().readBigInt64LE());
    const front = os.foreground();
    if (front === own) return; // đang mở hẳn Mark 5 rồi
    const { work, scale } = os.monitor(front || own);
    const edge = work.l + Math.max(Math.round(MIN_WIDTH * scale), Math.round((work.r - work.l) / 4));
    const saved = os.placement(own);
    shown = { win, own, front, saved, onTop: win.isAlwaysOnTop(), pushed: null };
    os.animate(own, false);
    fit(own, saved, { ...work, r: edge });
    restack(own, TOPMOST);
    shown.pushed = push(front, { ...work, l: edge });
  }

  function hide() {
    if (!shown) return;
    const { win, own, front, saved, onTop, pushed } = shown;
    shown = null;
    const os = win32();
    const current = os.foreground();
    if (pushed) putBack(pushed);
    if (!win.isDestroyed()) {
      if (!onTop) restack(own, NOT_TOPMOST);
      if (saved.showCmd === SW.normal) {
        os.setPlacement(own, { ...saved, showCmd: SW.showNoActivate });
        if (!onTop && os.isWindow(front)) restack(own, front);
      } else {
        const flags = saved.showCmd === SW.maximized ? RESTORE_TO_MAXIMIZED : saved.flags;
        os.setPlacement(own, { ...saved, flags, showCmd: SW.minimizeNoActivate });
      }
      os.animate(own, true);
    }
    // Trả con trỏ gõ về cửa sổ đang dùng trước khi thả phím
    const target = current && current !== own ? current : front;
    if (target && os.isWindow(target) && os.foreground() !== target) os.setForeground(target);
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    if (accelerator) globalShortcut.unregister(accelerator);
    accelerator = '';
    hide();
  }

  function watch(name) {
    stop();
    const key = KEYS[name];
    if (!key) return;
    const os = win32();
    const down = (code) => (os.keyState(code) & 0x8000) !== 0;
    // Giữ phím này lại cho Mark 5 để chương trình khác không nhận nhầm
    if (globalShortcut.register(key.accelerator, () => {})) accelerator = key.accelerator;
    let held = down(key.code);
    timer = setInterval(() => {
      const now = down(key.code);
      if (now === held) return;
      held = now;
      if (!held) hide();
      else if (!OTHER_COMBO.some((code) => down(code) && !(code === LEFT_CTRL && down(RIGHT_ALT)))) show();
    }, 25);
  }

  return { watch, stop, show, hide };
}

module.exports = { createPeek };
