# VidHoa

**App desktop (macOS + Windows) tải video từ các nền tảng Trung Quốc — không cần đăng nhập, không cần tài khoản Trung Quốc.**

VidHoa kéo toàn bộ video của một tác giả / một bộ phim về app dưới dạng lưới poster như web xem phim, bấm một nút là tải tất cả. App chạy hoàn toàn bằng **phiên khách ẩn danh** — không tài khoản, không cookie cá nhân, không đăng nhập dưới bất kỳ hình thức nào.

> A guest-only desktop downloader for Chinese video platforms (Bilibili, Douyin, Kuaishou, Hongguo short dramas...). No account, no login — paste a link or pull a whole channel/series and download everything.

## Ủng hộ (Donate)

VidHoa miễn phí và mã nguồn mở. Nếu app hữu ích với bạn, có thể ủng hộ tác giả một ly cà phê qua Stripe (trả bằng thẻ quốc tế, nhập số tiền tuỳ tâm):

- Ủng hộ bằng **VNĐ**: **[donate.stripe.com — VNĐ](https://donate.stripe.com/9B64gAcQ66Yh7TSfaMgA801)**
- Ủng hộ bằng **yên Nhật (¥)**: **[donate.stripe.com — JPY](https://donate.stripe.com/eVqeVe2bs2I12zy0fSgA800)**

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
| **Bilibili** | Tải lẻ tới 1080p, kéo toàn bộ kênh UP chủ, kho phim bộ (khách tối đa 480p, tập Hội viên chỉ tải được 6 phút xem thử) |
| **Douyin （抖音）** | Dán link tải ngay tại Trang chủ, hoặc lướt bằng trình duyệt khách tích hợp (bắt luồng ở tầng mạng) |
| **Hongguo — Hồng Quả （红果短剧）** | Kho phim ngắn trong app, tải **trọn bộ** kể cả tập khoá qua kênh app |
| **Xifan — Tây Phạn （西饭短剧）** | Kho phim ngắn trong app; tập mở tải trọn, tập khoá có bản rút gọn |
| **Hema — Hà Mã （河马剧场）** | Kho phim ngắn trong app; các tập miễn phí (thường là 5 tập đầu) tải trực tiếp 720p |
| **Kuaishou （快手）** | Dán link video để tải (parser không cần đăng nhập) |
| **YouTube / TikTok / Weibo...** | Qua yt-dlp; YouTube tự ưu tiên H.264 + AAC và tự chuyển mã nếu gặp AV1/Opus để mở được ở mọi trình phát |
| AcFun / Tencent / iQIYI / MGTV / Youku | Dán link qua yt-dlp — nội dung VIP/khoá vùng có thể không tải được |
| Xiaohongshu | **Không hỗ trợ** — nền tảng chặn phiên khách ở tầng máy chủ (bắt đăng nhập) |

## Hỏi đáp (FAQ)

**VidHoa là gì?**
VidHoa là ứng dụng desktop miễn phí, mã nguồn mở (MIT) cho macOS và Windows, dùng để tải video từ các nền tảng Trung Quốc như Douyin, Bilibili, Kuaishou và tải trọn bộ phim ngắn từ Hồng Quả （红果短剧）, Tây Phạn （西饭）, Hà Mã （河马剧场）. Điểm khác biệt: VidHoa chạy hoàn toàn bằng phiên khách ẩn danh — không cần đăng nhập, không cần tài khoản Trung Quốc, không dùng cookie cá nhân.

**Làm sao tải video Douyin （抖音） không cần tài khoản?**
Cài VidHoa, dán link video Douyin vào ô dán link ở Trang chủ rồi bấm "Kéo về" — app tự bắt luồng video bằng phiên khách và tải về dạng MP4 có đủ hình và tiếng. Cũng có thể mở mục Lướt web trong app, xem Douyin như khách và bấm "Tải video ở trang này".

**Làm sao tải trọn bộ phim ngắn Hồng Quả （红果短剧）?**
Mở Trang chủ của VidHoa — kho phim Hồng Quả hiện sẵn với tìm kiếm và các mục thể loại/bảng xếp hạng. Mở một bộ, bấm "Tải tất cả" để tải trọn bộ, kể cả các tập bị khoá trên web (app tải qua kênh app riêng).

**Tải video Bilibili không đăng nhập thì được chất lượng bao nhiêu?**
Khách ẩn danh tải được tối đa khoảng 480p với phim bộ và tới 1080p với một số video lẻ. Tập Hội viên (Premium) không đăng nhập chỉ tải được 6 phút xem thử — muốn tải đủ cần tài khoản Premium của chính bạn, VidHoa không hỗ trợ đường vòng cho nội dung VIP.

**VidHoa có miễn phí không? Có cần cài thêm phần mềm gì không?**
Miễn phí hoàn toàn và mã nguồn mở. App tự tải yt-dlp và ffmpeg ở lần chạy đầu tiên — bạn chỉ cần cài VidHoa là dùng được.

**Vì sao VidHoa không tải được Xiaohongshu （小红书） và tập VIP của Tencent/iQIYI/Youku?**
Các nền tảng này chặn phiên khách ngay ở tầng máy chủ và bắt đăng nhập bằng tài khoản thật. VidHoa giữ nguyên tắc chỉ dùng phiên khách nên không hỗ trợ — đây là giới hạn của nền tảng, không phải lỗi của app.

**VidHoa chạy trên hệ điều hành nào?**
macOS **13 Ventura trở lên** (chip Apple Silicon và Intel) và Windows 10/11 (64-bit). Từ bản 1.10.0, máy Mac chạy macOS 12 trở xuống không dùng được bản mới — hãy giữ nguyên bản 1.9.88. Tải bản cài ở mục Releases của repo này.

**Is there an English summary?**
VidHoa is a free, open-source desktop app (macOS + Windows) to download videos from Chinese platforms — Douyin, Bilibili, Kuaishou — and full short-drama series from Hongguo （红果短剧）, Xifan （西饭） and Hema （河马剧场） — with no account and no login: everything runs on an anonymous guest session. Paste a link, pull a whole channel or series, and download everything as MP4.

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

- macOS 13 trở lên: `VidHoa-<version>-arm64.dmg` (Mac chip Apple M1/M2/M3/M4) hoặc `VidHoa-<version>-x64.dmg` (Mac Intel). Không chắc máy mình chip gì: menu Apple () → "Giới thiệu về máy Mac này" — dòng Chip/Processor cho biết.
- Windows 10/11 (64-bit): `VidHoa-Setup-<version>.exe`

> ⚠️ **Máy Mac chạy macOS 12 trở xuống: đừng cài bản 1.10.0 trở lên** (app sẽ không mở được). Hãy giữ nguyên bản [1.9.88](../../releases/tag/v1.9.88) đang dùng tốt.

> ⚠️ **Mac báo "VidHoa bị hỏng, nên chuyển vào Thùng rác"?** App chưa ký Apple nên macOS gắn cờ cách ly — không phải hỏng thật. Mở Terminal, chạy lệnh sau rồi mở lại app:
>
> ```bash
> xattr -dr com.apple.quarantine /Applications/VidHoa.app
> ```

App chưa có chữ ký số nên lần mở đầu tiên hệ điều hành sẽ cảnh báo — cách qua từng trường hợp xem trong file hướng dẫn cài đặt đi kèm trong app (mục Cài đặt → Hướng dẫn cài đặt) hoặc [HUONG-DAN-DONG-GOI-VA-CAI-DAT.md](HUONG-DAN-DONG-GOI-VA-CAI-DAT.md).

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

Repo có sẵn GitHub Actions (`.github/workflows/build.yml`): vào tab **Actions → Build VidHoa → Run workflow** là máy chủ GitHub tự build 2 file .dmg (arm64 + x64) lẫn .exe và để ở mục **Artifacts**. Khi phát hành, đính kèm các file .dmg/.exe (kèm `latest.yml` + `.exe.blockmap` cho tự cập nhật Windows) **trực tiếp** lên Release — không đính kèm file zip artifact.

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
