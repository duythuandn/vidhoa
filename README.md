# VidHoa

**App desktop (macOS + Windows) tải video từ các nền tảng Trung Quốc — không cần đăng nhập, không cần tài khoản Trung Quốc.**

VidHoa kéo toàn bộ video của một tác giả / một bộ phim về app dưới dạng lưới poster như web xem phim, bấm một nút là tải tất cả. App chạy hoàn toàn bằng **phiên khách ẩn danh** — không tài khoản, không cookie cá nhân, không đăng nhập dưới bất kỳ hình thức nào.

> A guest-only desktop downloader for Chinese video platforms (Bilibili, Douyin, Kuaishou, Hongguo short dramas...). No account, no login — paste a link or pull a whole channel/series and download everything.

## Ủng hộ (Donate)

VidHoa miễn phí và mã nguồn mở. Nếu app hữu ích với bạn, có thể ủng hộ tác giả một ly cà phê qua Stripe (trả bằng thẻ quốc tế, nhập số tiền tuỳ tâm — nhập được cả VND lẫn JPY):

**[Ủng hộ VidHoa qua Stripe](https://donate.stripe.com/eVqeVe2bs2I12zy0fSgA800)**

## Ảnh chụp màn hình

| Trang chủ — kho phim ngắn Hồng Quả | Trang chủ — kho phim Tây Phạn |
|---|---|
| ![Trang chủ Hồng Quả](docs/screenshots/home-hongguo.jpg) | ![Trang chủ Tây Phạn](docs/screenshots/home-xifan.jpg) |

| Lướt web khách — xem và tải ngay tại trang | Thư viện video đã tải |
|---|---|
| ![Lướt web](docs/screenshots/browse-douyin.jpg) | ![Thư viện](docs/screenshots/library.jpg) |

## Nguồn hỗ trợ

| Nguồn | Trạng thái |
|---|---|
| **Bilibili** | Tải lẻ tới 1080p, kéo toàn bộ kênh UP chủ, kho phim bộ (khách tối đa 480p, tập Hội viên cần Premium) |
| **Douyin** | Tải qua trình duyệt khách tích hợp (bắt luồng ở tầng mạng) |
| **Hongguo (phim ngắn)** | Kho phim trong app, lấy đủ các tập mở cho khách |
| **Kuaishou** | Dán link video để tải (parser không cần đăng nhập) |
| **YouTube / TikTok / Weibo...** | Qua yt-dlp |
| AcFun / Tencent / iQIYI / MGTV / Youku | Dán link qua yt-dlp — nội dung VIP/khoá vùng có thể không tải được |
| Xiaohongshu | **Không hỗ trợ** — nền tảng chặn phiên khách ở tầng máy chủ (bắt đăng nhập) |

## Tính năng chính

- **Dán link là tải**: dán link hoặc cả đoạn văn chia sẻ → app tự nhận nền tảng, hiện thẻ video, chọn chất lượng và tải.
- **Kéo cả kênh / cả bộ**: dán link kênh Bilibili hoặc mở một bộ Hongguo → toàn bộ video hiện dạng lưới tập → *Tải tất cả* hoặc chọn từng tập.
- **Lướt web phiên khách**: trình duyệt tích hợp với nút "Tải video ở trang này" (đường tải chính cho Douyin).
- **Hàng đợi tải**: tối đa 5 video cùng lúc, có tiến độ / tốc độ / tạm dừng / tải tiếp.
- **Thư viện**: ảnh bìa tự cắt từ video, tìm kiếm, mở thư mục; **Lịch sử** tải thành công / lỗi với thông báo lỗi bằng tiếng người.
- **Theo dõi tác giả**: kiểm tra video mới của tác giả đã lưu.
- Giao diện sáng / tối / theo máy, cài đặt lưu ngay khi thay đổi.
- App **tự tải yt-dlp và ffmpeg** ở lần chạy đầu — người dùng không cần cài thêm gì.

## Tải bản cài

Vào mục **[Releases](../../releases)** của repo này để tải bản mới nhất:

- macOS: `VidHoa-<version>-arm64.dmg` (Mac chip Apple M1/M2/M3...) hoặc `VidHoa-<version>-x64.dmg` (Mac Intel)
- Windows: `VidHoa-Setup-<version>.exe`

App chưa có chữ ký số nên lần mở đầu tiên hệ điều hành sẽ cảnh báo — xem cách qua trong file hướng dẫn cài đặt đi kèm trong app (mục Cài đặt → Hướng dẫn cài đặt) hoặc [HUONG-DAN-DONG-GOI-VA-CAI-DAT.md](HUONG-DAN-DONG-GOI-VA-CAI-DAT.md).

## Hướng dẫn

- [Hướng dẫn sử dụng](HUONG-DAN-SU-DUNG.md) — các luồng dùng chính và xử lý sự cố thường gặp.
- [Hướng dẫn đóng gói & cài đặt](HUONG-DAN-DONG-GOI-VA-CAI-DAT.md) — build thủ công trên máy và qua GitHub Actions.

## Chạy từ mã nguồn

Yêu cầu: Node.js 20+.

```bash
git clone https://github.com/duythuandn/vidhoa.git
cd vidhoa
npm install
npm start
```

Đóng gói bản cài:

```bash
npm run dist:mac   # .dmg (arm64 + x64) — cần biến CSC_IDENTITY_AUTO_DISCOVERY=false khi chưa có chứng chỉ Apple
npm run dist:win   # .exe (nên chạy trên máy Windows)
```

Repo có sẵn GitHub Actions (`.github/workflows/build.yml`): vào tab **Actions → Build VidHoa → Run workflow** là máy chủ GitHub tự build cả .dmg lẫn .exe và để ở mục **Artifacts**.

## Cấu trúc dự án

```
src/main/            Tiến trình chính Electron
  main.js            Cửa sổ, IPC, hàng đợi tải, kiểm chứng file sau tải
  preload.js         Cầu nối an toàn renderer ↔ main
  engine/
    parse.js         Nhận diện nền tảng từ link
    ytdlp.js         Tải/gọi yt-dlp + ffmpeg
    kuaishou.js      Parser SSR Kuaishou (không đăng nhập)
    catalog.js       Kho phim bộ + video hot Bilibili
    hongguo.js       Kho phim ngắn Hongguo (dữ liệu SSR)
    hongguo_api.js   API app Hongguo bằng thiết bị khách ẩn danh (ký yêu cầu)
src/renderer/        Giao diện (HTML/CSS/JS thuần)
build/               Icon đóng gói
test/                Test engine
```

## Đóng góp

Mọi đóng góp đều được chào đón: mở Issue khi gặp lỗi (kèm link video và ảnh chụp màn hình nếu có), gửi Pull Request khi sửa lỗi hoặc thêm nguồn mới. Nguyên tắc không thay đổi của dự án: **chỉ phiên khách — không đăng nhập, không tài khoản, không cookie cá nhân của người dùng.**

## Lưu ý pháp lý

VidHoa là công cụ tải video cho mục đích **cá nhân**. Hãy tôn trọng bản quyền của tác giả và điều khoản sử dụng của từng nền tảng; không dùng video tải về cho mục đích thương mại khi chưa có quyền. Tác giả dự án không chịu trách nhiệm cho việc sử dụng sai mục đích.

## Tác giả

**Tiến Thuận** — [Facebook](https://www.facebook.com/tienthuan.official) · Một sản phẩm trong hệ sinh thái [VoxStudio](https://www.voxstudio.vn)

## Giấy phép

[MIT](LICENSE)
