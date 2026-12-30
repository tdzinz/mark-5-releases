export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface SavedDevices {
  mic?: string;
  speaker?: string;
  headphone?: string;
  clientSource?: string;
  /** Tên hiển thị khi chương trình đã chọn chưa mở. */
  clientAppName?: string;
}

const STORAGE_KEY = 'mark5_devices';

/** Mic ảo: nối tiếng từ app sang Zoom/Meet/Teams. */
export const isVirtualDevice = (label: string) => /cable|voicemeeter|virtual audio/i.test(label);

/**
 * Mic thật để chọn. Bỏ mục "Default" và "Communications": hai mục này chạy theo Windows
 * nên có thể tự đổi sang mic ảo, khi đó app nghe chính tiếng Anh của mình.
 */
export function realMics(list: AudioDeviceOption[]): AudioDeviceOption[] {
  const real = list.filter((d) => !isVirtualDevice(d.label));
  const fixed = real.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications');
  return fixed.length > 0 ? fixed : real;
}

export function loadSavedDevices(): SavedDevices {
  try {
    return (JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as SavedDevices) ?? {};
  } catch {
    return {};
  }
}

export function saveDevices(patch: SavedDevices): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...loadSavedDevices(), ...patch }));
  } catch {
    // Không lưu được thì lần sau chọn lại
  }
}

/** Ưu tiên: thiết bị đã lưu theo tên, thiết bị đang chọn, thiết bị nên dùng, thiết bị đầu tiên. */
export function pickDevice(
  list: AudioDeviceOption[],
  currentId: string,
  savedLabel?: string,
  prefer?: (device: AudioDeviceOption) => boolean
): string {
  const found =
    (savedLabel && list.find((d) => d.label === savedLabel)) ||
    // Tên đã lưu có thể là "Default - Microphone (...)"
    (savedLabel && list.find((d) => d.label && savedLabel.endsWith(d.label))) ||
    (!prefer && list.find((d) => d.deviceId === currentId)) ||
    (prefer && list.find(prefer)) ||
    list.find((d) => d.deviceId === currentId) ||
    list[0];
  return found?.deviceId ?? 'default';
}
