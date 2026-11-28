# VidHoa 1.0.0 — App tải video đa nền tảng Trung Quốc (Mac + Windows)

Tải video từ Douyin, Bilibili, Xiaohongshu, Kuaishou, Weibo, TikTok, YouTube.
**Không cần đăng nhập, không cần tài khoản Trung Quốc.** Giao diện kiểu web xem phim theo bản thiết kế đã duyệt ngày 28/11/2026.

## Tính năng
- Dán link (hoặc cả đoạn văn chia sẻ) → tự nhận nền tảng, hiện thẻ video, chọn 480p/720p/1080p/4K, Tải ngay hoặc Chỉ lấy MP3
- Dán link kênh Bilibili / bộ sưu tập → kéo toàn bộ danh sách về dạng lưới tập như web phim → "Tải tất cả" hoặc tick chọn từng tập
- Theo dõi tác giả: bấm "Kiểm tra video mới" → có tập mới tự thêm vào hàng đợi tải
- Hàng đợi tải: nhiều video cùng lúc (1–3), tiến độ + tốc độ + thời gian còn lại, tạm dừng / tải tiếp / xoá
- Thư viện: tìm kiếm, mở thư mục, chép sang thư mục DubAI để lồng tiếng
- Lịch sử tải thành công / lỗi (lỗi dịch sang tiếng người)
- Cài đặt: thư mục tải, chất lượng mặc định, số tải cùng lúc, cookie khách từ Chrome/Edge/Firefox (cho Douyin/Xiaohongshu — chỉ là cookie khách ghé web, KHÔNG phải đăng nhập), thư mục DubAI
- Engine 3 lớp: yt-dlp (tự tải bản mới nhất lần đầu chạy) → parser SSR riêng cho Kuaishou → cookie khách từ trình duyệt cho Douyin/XHS. Ghép hình/tiếng bằng ffmpeg hệ thống hoặc bản trong thư mục bin của app.

## Cách chạy trên Mac của Tiến (bản dev, chưa đóng gói)
```bash
cd vidhoa-app
npm install
npm start
```
Lần đầu mở app sẽ tự tải engine yt-dlp (cần mạng). Muốn có ffmpeg chất lượng ghép tốt nhất: `brew install ffmpeg` (không có vẫn chạy, yt-dlp tự dùng bản sẵn có nếu tìm thấy).

## Đóng gói bản cài
```bash
npm run dist:mac   # ra dist/VidHoa-1.0.0-arm64.dmg (chạy trên Mac Apple Silicon)
npm run dist:win   # ra dist/VidHoa-Setup-1.0.0.exe (chạy lệnh này trên Windows, hoặc trên Mac có wine)
```
Lưu ý: bản .dmg chưa ký Apple Developer nên lần đầu mở trên Mac cần chuột phải → Mở (Open) để qua Gatekeeper.

## Test engine (không cần mở giao diện)
```bash
npm run test:engine
```
Test bằng link thật: bóc link từ văn share, nhận diện nền tảng, probe Bilibili, kéo kênh Bilibili, probe + tải file thật Kuaishou, thông báo lỗi cookie Douyin.

## Giới hạn đã biết (từ test thật 28/11/2026)
- Douyin/Xiaohongshu: nếu chưa có cookie khách, app báo lỗi hướng dẫn vào Cài đặt chọn trình duyệt — mở 2 trang đó bằng Chrome 1 lần rồi thử lại. Một số link Xiaohongshu phải là link chia sẻ đầy đủ (có mã trong link).
- Bilibili: không tài khoản tối đa 1080p thường; bản 1080p+/4K cần tài khoản Premium của chính Bilibili (app không can thiệp). Gọi kéo kênh dồn dập có thể bị Bilibili chặn tạm (412) — app tự chờ và thử lại 1 lần.
- Nội dung trả phí/DRM (phim VIP Youku/iQiyi/Tencent) không hỗ trợ.
