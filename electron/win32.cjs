// Các lệnh của Windows mà Electron không có sẵn; chỉ nạp khi cần
const path = require('node:path');

let api = null;

function win32() {
  if (api) return api;
  const koffi = require('koffi');
  const RECT = koffi.struct({ l: 'int', t: 'int', r: 'int', b: 'int' });
  const POINT = koffi.struct({ x: 'int', y: 'int' });
  const PLACEMENT = koffi.struct({
    length: 'uint', flags: 'uint', showCmd: 'uint', min: POINT, max: POINT, normal: RECT,
  });
  const MONITOR = koffi.struct({ size: 'uint', monitor: RECT, work: RECT, flags: 'uint' });
  const out = (type) => koffi.out(koffi.pointer(type));
  const inout = (type) => koffi.inout(koffi.pointer(type));
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const shcore = koffi.load('shcore.dll');
  const user = (name, result, args) => user32.func('__stdcall', name, result, args);

  const getPlacement = user('GetWindowPlacement', 'int', ['intptr', inout(PLACEMENT)]);
  const getRect = user('GetWindowRect', 'int', ['intptr', out(RECT)]);
  const getFrame = dwmapi.func('__stdcall', 'DwmGetWindowAttribute', 'int', ['intptr', 'uint', out(RECT), 'uint']);
  const setAttribute = dwmapi.func('__stdcall', 'DwmSetWindowAttribute', 'int', ['intptr', 'uint', 'int *', 'uint']);
  const monitorFrom = user('MonitorFromWindow', 'intptr', ['intptr', 'uint']);
  const monitorInfo = user('GetMonitorInfoW', 'int', ['intptr', inout(MONITOR)]);
  const monitorDpi = shcore.func('__stdcall', 'GetDpiForMonitor', 'int', ['intptr', 'int', out('uint'), out('uint')]);
  const windowPid = user('GetWindowThreadProcessId', 'uint', ['intptr', out('uint')]);
  const openProcess = kernel32.func('__stdcall', 'OpenProcess', 'intptr', ['uint', 'int', 'uint']);
  const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', ['intptr']);
  const imageName = kernel32.func('__stdcall', 'QueryFullProcessImageNameW', 'int', ['intptr', 'uint', 'void *', inout('uint')]);

  api = {
    keyState: user('GetAsyncKeyState', 'int16', ['int']),
    foreground: user('GetForegroundWindow', 'intptr', []),
    setForeground: user('SetForegroundWindow', 'int', ['intptr']),
    isWindow: user('IsWindow', 'int', ['intptr']),
    setPlacement: user('SetWindowPlacement', 'int', ['intptr', koffi.pointer(PLACEMENT)]),
    setPos: user('SetWindowPos', 'int', ['intptr', 'intptr', 'int', 'int', 'int', 'int', 'uint']),
    style: user('GetWindowLongW', 'int', ['intptr', 'int']),
    placement(hwnd) {
      const value = { length: koffi.sizeof(PLACEMENT) };
      return getPlacement(hwnd, value) ? value : null;
    },
    rect(hwnd) {
      const value = {};
      getRect(hwnd, value);
      return value;
    },
    /** Phần nhìn thấy được, không tính viền trong suốt quanh cửa sổ. */
    frame(hwnd) {
      const value = {};
      return getFrame(hwnd, 9, value, koffi.sizeof(RECT)) === 0 ? value : api.rect(hwnd);
    },
    animate: (hwnd, on) => void setAttribute(hwnd, 3, [on ? 0 : 1], 4),
    monitor(hwnd) {
      const handle = monitorFrom(hwnd, 2);
      const info = { size: koffi.sizeof(MONITOR) };
      monitorInfo(handle, info);
      const dpi = [96];
      monitorDpi(handle, 0, dpi, [96]);
      return { work: info.work, scale: dpi[0] / 96 };
    },
    exeOf(hwnd) {
      const pid = [0];
      windowPid(hwnd, pid);
      const process = openProcess(0x1000, 0, pid[0]);
      if (!process) return '';
      const name = Buffer.alloc(2048);
      const size = [1024];
      const ok = imageName(process, 0, name, size);
      closeHandle(process);
      return ok ? path.win32.basename(name.toString('utf16le', 0, size[0] * 2)).toLowerCase() : '';
    },
  };
  return api;
}

module.exports = { win32 };
