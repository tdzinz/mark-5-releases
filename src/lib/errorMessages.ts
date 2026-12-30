export type ErrorKind =
  | 'mic-permission'
  | 'mic-not-found'
  | 'invalid-key'
  | 'quota-exceeded'
  | 'network'
  | 'audio-file'
  | 'unknown';

export interface AppErrorInfo {
  kind: ErrorKind;
  title: string;
  action: string;
  retryable: boolean;
}

export function classifyMicrophoneError(err: unknown): AppErrorInfo {
  const name = err instanceof DOMException ? err.name : (err as { name?: string })?.name ?? '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const lower = `${name} ${msg}`.toLowerCase();

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    lower.includes('permission') ||
    lower.includes('denied')
  ) {
    return {
      kind: 'mic-permission',
      title: 'Chưa cho phép truy cập micro.',
      action:
        'Bấm vào biểu tượng ổ khóa hoặc micro trên thanh địa chỉ trình duyệt, chọn "Cho phép" Micro, sau đó bấm "Bắt đầu dịch" lại.',
      retryable: false,
    };
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError' ||
    lower.includes('not found') ||
    lower.includes('no audio') ||
    lower.includes('requested device not found')
  ) {
    return {
      kind: 'mic-not-found',
      title: 'Không tìm thấy micro trên máy.',
      action:
        'Kiểm tra xem micro đã cắm chặt và được bật trong Cài đặt âm thanh Windows chưa, bấm tải lại danh sách thiết bị, hoặc dùng nút "Thử bằng file ghi âm".',
      retryable: false,
    };
  }

  return {
    kind: 'unknown',
    title: 'Không thể mở micro.',
    action:
      'Đóng các ứng dụng khác đang chiếm micro, kiểm tra quyền riêng tư micro trong Windows rồi bấm "Bắt đầu dịch" lại.',
    retryable: false,
  };
}

export function classifyLiveApiError(err: unknown, closeReason?: string): AppErrorInfo {
  const raw = [
    err instanceof Error ? err.message : typeof err === 'string' ? err : '',
    closeReason ?? '',
  ]
    .filter(Boolean)
    .join(' | ');
  const lower = raw.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid_argument') && lower.includes('key') ||
    lower.includes('unauthenticated') ||
    lower.includes('permission_denied') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('missing api key') ||
    lower.includes('api key must be set')
  ) {
    return {
      kind: 'invalid-key',
      title: 'Gemini API Key không hợp lệ hoặc không có quyền truy cập.',
      action:
        'Kiểm tra lại API key trong Google AI Studio (đảm bảo không thừa dấu cách và dự án có quyền dùng model gemini-4-live-translate), nhập key mới rồi bấm "Bắt đầu dịch".',
      retryable: false,
    };
  }

  if (
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('429') ||
    lower.includes('billing') ||
    lower.includes('free tier')
  ) {
    return {
      kind: 'quota-exceeded',
      title: 'Đã hết lượt miễn phí hoặc vượt giới hạn gọi API.',
      action:
        'Chờ hạn mức được làm mới, đổi sang Gemini API Key khác, hoặc bật thanh toán trong Google AI Studio rồi thử lại.',
      retryable: false,
    };
  }

  if (
    !navigator.onLine ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('offline') ||
    lower.includes('websocket') ||
    lower.includes('connection') ||
    lower.includes('1006') ||
    lower.includes('timeout') ||
    lower.includes('econnreset')
  ) {
    return {
      kind: 'network',
      title: 'Mất kết nối mạng tới máy chủ dịch.',
      action:
        'Kiểm tra kết nối Internet, Wi-Fi hoặc VPN của bạn. Hệ thống sẽ tự phát im lặng cho khách và thử nối lại tối đa 5 lần.',
      retryable: true,
    };
  }

  if (lower.includes('not found') || lower.includes('404') || lower.includes('model')) {
    return {
      kind: 'unknown',
      title: 'Không thể khởi tạo phiên với model gemini-4-live-translate.',
      action:
        'Kiểm tra lại Gemini API Key có quyền truy cập model gemini-4-live-translate trên Gemini Live API (v1beta) hay không, rồi thử lại.',
      retryable: false,
    };
  }

  return {
    kind: 'network',
    title: 'Kết nối dịch bị gián đoạn.',
    action:
      'Đang giữ im lặng cho khách và thử nối lại. Nếu vẫn lỗi, kiểm tra mạng và API Key rồi bấm "Bắt đầu dịch" lại.',
    retryable: true,
  };
}

export function createMissingKeyError(): AppErrorInfo {
  return {
    kind: 'invalid-key',
    title: 'Chưa có Gemini API Key.',
    action:
      'Nhập Gemini API Key của bạn vào ô "Gemini API Key" ở cột trái (hoặc cấu hình VITE_GEMINI_API_KEY trong file .env) rồi bấm "Bắt đầu dịch".',
    retryable: false,
  };
}

export function createReconnectExhaustedError(): AppErrorInfo {
  return {
    kind: 'network',
    title: 'Mất mạng — đã tự nối lại 5 lần nhưng không thành công.',
    action:
      'Hệ thống đang giữ im lặng cho khách. Hãy kiểm tra lại kết nối Internet / Wi-Fi rồi bấm "Bắt đầu dịch" để kết nối lại.',
    retryable: false,
  };
}
