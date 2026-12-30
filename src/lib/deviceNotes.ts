import type { SelectOption } from '../components/StudioSelect';
import { isBrowser } from './appAudio';
import type { AudioApp } from './desktop';
import { type AudioDeviceOption, isVirtualDevice } from './devices';

type Note = Pick<SelectOption, 'note' | 'tone'>;

const good = (note: string): Note => ({ note, tone: 'good' });
const bad = (note: string): Note => ({ note, tone: 'bad' });

const followsWindows = ({ deviceId }: AudioDeviceOption) =>
  deviceId === 'default' || deviceId === 'communications';

const CALL_APPS = /^(zoom|ms-teams|teams|skype|discord|telegram|whatsapp|messenger|webex|slack|viber|zalo)/i;

/** Nên chọn lên đầu, dễ nhầm xuống cuối. */
export function recommendedFirst(options: SelectOption[]): SelectOption[] {
  const rank = ({ tone }: SelectOption) => (tone === 'good' ? 0 : tone === 'bad' ? 2 : 1);
  return [...options].sort((a, b) => rank(a) - rank(b));
}

const withNotes = (devices: AudioDeviceOption[], noteOf: (device: AudioDeviceOption) => Note) =>
  recommendedFirst(devices.map((d) => ({ value: d.deviceId, label: d.label, ...noteOf(d) })));

function micKind(label: string): string {
  if (/hands-free|bluetooth|airpods|buds/i.test(label)) return 'mic tai nghe Bluetooth';
  if (/webcam|camera|\bcam\b/i.test(label)) return 'mic trên webcam';
  if (/usb/i.test(label)) return 'mic USB của bạn';
  if (/realtek|high definition/i.test(label)) return 'mic cắm vào máy tính hoặc mic liền máy';
  return 'mic của bạn';
}

/** Micro của tôi. */
export function micOptionsWithNotes(mics: AudioDeviceOption[]): SelectOption[] {
  const notMic = (label: string) => /stereo mix|line in/i.test(label);
  const onlyOne = mics.filter((m) => !notMic(m.label)).length === 1;
  return withNotes(mics, ({ label }) => {
    if (/stereo mix/i.test(label)) return bad('Đừng chọn: đây là tiếng loa máy tính, không phải mic');
    if (/line in/i.test(label)) return bad('Đừng chọn: cổng nối máy nghe nhạc, không phải mic');
    const kind = micKind(label);
    return onlyOne ? good(`Nên chọn: ${kind}`) : { note: kind[0].toUpperCase() + kind.slice(1) };
  });
}

/** Thiết bị phát tiếng Anh cho khách. */
export function clientSpeakerOptionsWithNotes(speakers: AudioDeviceOption[]): SelectOption[] {
  return withNotes(speakers, (device) => {
    if (followsWindows(device)) return bad('Đừng chọn: tự đổi theo Windows');
    if (/^cable input/i.test(device.label)) return good('Nên chọn: gửi tiếng Anh sang khách');
    if (/^cable in 16/i.test(device.label)) return bad('Đừng chọn: tên gần giống nhưng không phải dòng cần dùng');
    if (isVirtualDevice(device.label)) return { note: 'Mic ảo khác' };
    return bad('Chỉ để nghe thử, khách không nghe');
  });
}

/** Loa hoặc tai nghe đọc tiếng Việt cho tôi. */
export function headphoneOptionsWithNotes(speakers: AudioDeviceOption[]): SelectOption[] {
  return withNotes(speakers, (device) => {
    const { label } = device;
    if (isVirtualDevice(label)) return bad('Đừng chọn: khách sẽ nghe cả giọng tiếng Việt');
    if (followsWindows(device)) return { note: 'Tự đổi theo loa Windows đang dùng' };
    if (/digital output|s\/?pdif|optical/i.test(label)) return bad('Cổng âm thanh số, thường không có tiếng');
    if (/nvidia|amd high|display audio|hdmi/i.test(label)) return bad('Loa của màn hình, có thể không có tiếng');
    if (/hands-free|bluetooth|airpods|buds/i.test(label)) return { note: 'Tai nghe Bluetooth' };
    if (/usb/i.test(label)) return { note: 'Tai nghe cắm vào thiết bị USB' };
    if (/^(speakers|loa)\b.*realtek/i.test(label)) return good('Nên chọn: loa máy tính của bạn');
    if (/^(headphones|headset|tai nghe)/i.test(label)) return { note: 'Tai nghe của bạn' };
    return { note: 'Loa hoặc tai nghe khác' };
  });
}

export const isCallApp = (exe: string) => isBrowser(exe) || CALL_APPS.test(exe);

/** Các chương trình đang gọi khi chương trình đang chọn thì không; rỗng là không thấy gì nhầm. */
export function callsElsewhere(chosenExe: string, micApps: AudioApp[]): AudioApp[] {
  if (!chosenExe || micApps.some((a) => a.exe === chosenExe)) return [];
  return micApps.filter((a) => isCallApp(a.exe));
}

/** Một chương trình trong danh sách nguồn tiếng khách. */
export function appNote(exe: string, name: string, usesMic = false): Note {
  if (usesMic && isCallApp(exe)) return good('Nên chọn: đang có cuộc gọi ở đây');
  if (isBrowser(exe)) return good(`Chọn khi mở Meet hoặc Free4Talk trong ${name}`);
  if (CALL_APPS.test(exe)) return good(`Chọn khi gọi khách bằng ${name}`);
  return { note: `Chỉ nghe tiếng của ${name}` };
}

export const SOURCE_NOTES = {
  off: { note: 'Không nghe và không dịch lời khách' } as Note,
  everything: bad('Dễ lẫn: nghe cả video, nhạc và thông báo'),
  device: { note: 'Chỉ dùng khi tiếng khách đi vào thiết bị này' } as Note,
};
