# VidHoa — Hướng dẫn đóng gói & cài đặt trên máy khách

## PHẦN A — Đóng gói (làm trên máy Mac của anh)

Mở Terminal, chạy lần lượt:

```bash
cd ~/Desktop/vidhoa-app
npm install
```

### 1. Đóng gói bản Mac (.dmg)

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac
```

- Biến `CSC_IDENTITY_AUTO_DISCOVERY=false` là bắt buộc khi chưa có chứng chỉ Apple: nó bảo công cụ đóng gói "cứ build không chữ ký", tránh lỗi tự tìm chứng chỉ rồi dừng giữa chừng.
- Kết quả nằm trong thư mục `dist/` (lệnh `dist:mac` build cả 2 kiến trúc):
  - `VidHoa-<phiên bản>-arm64.dmg` — cho Mac chip Apple Silicon (M1/M2/M3/M4)
  - `VidHoa-<phiên bản>-x64.dmg` — cho Mac chip Intel
- Yêu cầu máy khách: **macOS 13 trở lên** (từ bản 1.10.0). Máy macOS 12 trở xuống dùng bản 1.9.88.
- Gửi cho khách đúng bản theo chip máy của họ. Không chắc thì hỏi khách: menu Apple () → "Giới thiệu về máy Mac này" — dòng Chip/Processor cho biết loại nào.

### 2. Đóng gói bản Windows (.exe)

```bash
npm run dist:win
```

- Kết quả: `dist/VidHoa-Setup-<phiên bản>.exe`
- Lưu ý thật: đóng gói bản Windows từ máy Mac phải qua Wine, trên Mac Apple Silicon hay lỗi vặt. Cách chắc chắn nhất là chạy lệnh này trên một máy Windows (cài Node.js, copy thư mục `vidhoa-app` sang, `npm install` rồi `npm run dist:win`). Nếu build trên Mac lỗi, đừng cố sửa Wine — mượn máy Windows build 10 phút là xong.

### 3. Điều kiện phía máy khách (đã được app tự lo)

- Lần chạy đầu tiên, app **tự tải** 2 công cụ phụ (yt-dlp và ffmpeg) về máy — khách chỉ cần có mạng ở lần mở đầu, không phải cài thêm gì.
- Từ lần sau chạy bình thường, không cần mạng cho phần cài đặt nữa.
- **File hướng dẫn cho khách đã đóng gói sẵn trong app**: file `HUONG-DAN-CAI-DAT.html` ở thư mục gốc của dự án được tự đưa vào gói khi đóng gói (khai báo `extraResources` trong `package.json`). Trong app đã cài, khách mở lại được ở **Cài đặt → Hướng dẫn cài đặt → Mở hướng dẫn**.
- Lưu ý: lúc khách bị Apple chặn ở lần mở đầu tiên, họ **chưa mở được app** để đọc hướng dẫn bên trong — nên khi gửi file .dmg cho khách, gửi kèm luôn file `HUONG-DAN-CAI-DAT.html` (lấy ngay trong thư mục `vidhoa-app`) để họ đọc trước khi cài. Nội dung hai bản giống hệt nhau.

---

## PHẦN B — Hướng dẫn cài trên máy khách Mac (gửi nguyên văn cho khách)

> **Cài đặt VidHoa trên Mac**
>
> 1. Mở file `VidHoa-....dmg` đã tải về, kéo biểu tượng **VidHoa** vào thư mục **Applications (Ứng dụng)**.
> 2. Mở VidHoa từ thư mục Ứng dụng. Nếu macOS hiện thông báo chặn (vì ứng dụng chưa đăng ký chữ ký với Apple), làm theo đúng trường hợp dưới đây:
>
> **Trường hợp 1 — hiện "Apple không thể kiểm tra phần mềm độc hại" / "không mở được vì nhà phát triển không xác định":**
> - Mở **Cài đặt hệ thống (System Settings)** → **Quyền riêng tư & Bảo mật (Privacy & Security)**
> - Kéo xuống mục **Bảo mật (Security)**, sẽ thấy dòng nhắc tới VidHoa → bấm **Vẫn mở (Open Anyway)**
> - Nhập mật khẩu máy (nếu hỏi) → bấm **Mở (Open)**
> - Từ lần sau mở VidHoa bình thường, không hỏi nữa.
> - (macOS đời mới không còn cách "chuột phải → Mở" nữa, cứ làm theo cách trên.)
>
> **Trường hợp 2 — hiện "VidHoa bị hỏng, nên chuyển vào Thùng rác" hoặc app tự bị xoá:**
> - Mở ứng dụng **Terminal** (trong Applications → Utilities, hoặc tìm bằng Spotlight: Cmd + Space, gõ "Terminal")
> - Dán dòng lệnh sau rồi Enter:
>
> ```
> xattr -dr com.apple.quarantine /Applications/VidHoa.app
> ```
>
> - Mở lại VidHoa — sẽ chạy bình thường.
>
> Đây là cơ chế bảo vệ mặc định của Apple với mọi ứng dụng phân phối ngoài App Store khi chưa mua chứng chỉ ký số — không phải lỗi của máy bạn.

## PHẦN C — Hướng dẫn cài trên máy khách Windows (gửi nguyên văn cho khách)

> **Cài đặt VidHoa trên Windows**
>
> 1. Chạy file `VidHoa-Setup-....exe`.
> 2. Nếu Windows hiện màn hình xanh "Windows protected your PC / Windows đã bảo vệ PC của bạn": bấm **More info (Thông tin thêm)** → **Run anyway (Vẫn chạy)**.
> 3. Làm theo các bước cài đặt như bình thường (Next → Install).
>
> Thông báo này xuất hiện vì ứng dụng chưa mua chứng chỉ ký số Windows — mọi phần mềm cài ngoài Microsoft Store chưa có chứng chỉ đều gặp.

---

## PHẦN D — Muốn khách mở app không gặp cảnh báo nào (khi bán thật)

Cách duy nhất để hết hẳn các cảnh báo trên là ký số + công chứng:

- **Apple Developer Program — 99 USD/năm**: có chứng chỉ Developer ID → ký app + gửi Apple notarize (tự động trong lúc đóng gói khi có chứng chỉ). Khách mở app lần đầu không thấy bất kỳ cảnh báo nào.
- **Windows**: mua chứng chỉ ký mã (code signing certificate) của các hãng CA (vài trăm USD/năm) → hết cảnh báo SmartScreen sau một thời gian tích lũy uy tín.

Giai đoạn thử nghiệm / khách quen: dùng Phần B và C là đủ. Khi bắt đầu bán thật, nên mua gói Apple trước vì khách Mac chiếm phần lớn và cảnh báo "bị hỏng" ở Trường hợp 2 dễ làm khách sợ.

## Ghi chú kỹ thuật

- App đang dùng Electron 45.7.0 (từ bản 1.10.0) — dòng còn được vá bảo mật; Electron 39 đã hết vá sau 39.8.10. Electron 45 yêu cầu **macOS 13 trở lên**: máy macOS 12 trở xuống giữ bản 1.9.88, ghi rõ trong ghi chú phát hành và không xoá release 1.9.88.
- Phát hành: đính kèm trực tiếp 2 file .dmg (arm64 + x64) và bộ Windows (.exe + latest.yml + .exe.blockmap) lên GitHub Release — không đính kèm file zip artifact (VidHoa-mac.zip/VidHoa-windows.zip) như các bản cũ.
- CI dùng `npm ci`: mỗi lần đổi version/dependency phải commit kèm `package-lock.json` mới, nếu không workflow sẽ lỗi.
- Mỗi lần xuất bản mới: tăng số phiên bản trong `package.json` trước khi đóng gói để tên file .dmg/.exe không trùng bản cũ.
