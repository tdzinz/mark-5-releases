import { desktop } from './desktop';

/** Nhật ký kết nối để dò lỗi. Chỉ ghi trạng thái và số đếm, không ghi lời nói hay API key. */
export function logConnection(side: string, text: string): void {
  const time = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  const safe = text.replace(/AIza[\w-]+/g, '***').replace(/([?&]key=)[^&\s]+/g, '$1***');
  void desktop?.writeLog(`${time} ${side.padEnd(5)} ${safe}`).catch(() => undefined);
}
