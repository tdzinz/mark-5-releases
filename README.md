# Mark 5

Dịch cuộc gọi hai chiều Việt ↔ Anh trên Windows. Bạn nói tiếng Việt, khách nghe tiếng Anh. Khách nói tiếng Anh, bạn đọc tiếng Việt.

## Chỉ muốn dùng app

[Tải bản mới nhất](https://github.com/tdzinz/mark-5-releases/releases/latest): chọn file `Mark-5-Setup-….exe`. Cài một lần, các bản sau Mark 5 tự cập nhật.

1. Chạy file vừa tải. Nếu Windows hiện "Windows protected your PC", bấm **More info → Run anyway**. Bảng này hiện vì bộ cài chưa có chữ ký số trả phí.
2. Cài mic ảo [VB-CABLE](https://vb-audio.com/Cable/), rồi khởi động lại máy.
3. Bấm biểu tượng loa ở góc phải màn hình và chọn lại loa hoặc tai nghe của bạn, vì VB-CABLE hay tự đổi loa.
4. Tạo key Gemini của riêng bạn tại [Google AI Studio](https://aistudio.google.com/apikey) và dán vào ô **Gemini API Key** trong Mark 5.
5. Trong Google Meet, chọn micrô **CABLE Output** và để mic bật. Trong Mark 5, chọn thiết bị phát cho khách là **CABLE Input**.

Cần Windows 11 (64-bit). Với gói Gemini miễn phí, Google có thể dùng nội dung cuộc gọi để cải thiện sản phẩm.

## Chạy từ mã nguồn

Cần Windows 11 (64-bit) và [Node.js](https://nodejs.org) 22 trở lên.

```powershell
git clone https://github.com/tdzinz/mark-5-releases.git
cd mark-5-releases
npm install
npm run app
```

`npm run app` dựng phần nghe tiếng (`native/AppAudio.cs`, dùng trình biên dịch C# có sẵn trong Windows), dựng giao diện rồi mở app. Lần đầu sẽ tải thêm phần lõi Electron nên lâu hơn. Bản chạy kiểu này không tự cập nhật.

| Thư mục | Nội dung |
|---|---|
| `src/` | Giao diện (React) và phần nối với Gemini |
| `electron/` | Cửa sổ, phím tắt, chấm trạng thái, tự cập nhật |
| `native/` | Nghe tiếng của riêng một chương trình |
| `scripts/` | Đóng và ký bản phát hành |

### Tự đóng bộ cài

```powershell
npx electron-builder --win
```

Bộ cài nằm trong `release/`. Trước khi đóng, hãy đổi `appId`, `productName` và mục `publish` trong `package.json`. Nếu giữ nguyên, bản của bạn sẽ cài đè Mark 5 và bị bản chính thức thay thế ở lần cập nhật sau.

`npm run dist` chỉ dành cho chủ app, vì cần khóa ký bản cập nhật. Khóa đó không nằm trong kho này.

Đừng đưa key Gemini vào mã nguồn. Dán key trong app, Windows sẽ mã hóa và chỉ lưu trên máy bạn.
