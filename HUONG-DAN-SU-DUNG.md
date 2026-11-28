# Hướng dẫn sử dụng VidHoa

VidHoa tải video từ các nền tảng Trung Quốc về máy mà **không cần tài khoản, không cần đăng nhập** — app luôn hoạt động bằng phiên khách ẩn danh.

## 1. Cài đặt

- Tải file cài từ mục **Releases** của repo: Mac dùng file `.dmg`, Windows dùng file `.exe`.
- Lần mở đầu tiên máy sẽ cảnh báo bảo mật vì app chưa có chữ ký số:
  - **Mac**: nếu báo "không kiểm tra được phần mềm độc hại" → mở *Cài đặt hệ thống → Quyền riêng tư & Bảo mật* → bấm **Vẫn mở**. Nếu app bị báo "hỏng" hoặc bị đưa vào thùng rác → mở Terminal, chạy `xattr -dr com.apple.quarantine /Applications/VidHoa.app`.
  - **Windows**: bấm **More info → Run anyway** ở hộp SmartScreen.
- Lần chạy đầu tiên app tự tải thêm 2 công cụ phụ (yt-dlp, ffmpeg) nên cần có mạng một lần; các lần sau dùng bình thường.

## 2. Tải một video bằng link

1. Ở **Trang chủ**, dán link video (hoặc cả đoạn văn chia sẻ có chứa link) vào ô dán link.
2. App hiện thẻ video với các mức chất lượng — chọn mức muốn tải rồi bấm **Tải**.
3. Theo dõi tiến độ ở mục **Đang tải**; xong thì video nằm trong **Thư viện** và thư mục tải trên máy.

## 3. Tải cả kênh / cả bộ

- **Bilibili**: dán link kênh của UP chủ → app kéo toàn bộ video về dạng lưới → bấm **Tải tất cả** hoặc tick chọn từng video. Kho **Phim bộ** ở Trang chủ cũng hoạt động tương tự theo từng tập (khách xem/tải tối đa 480p; tập gắn nhãn Hội viên cần tài khoản Premium của Bilibili — app không hỗ trợ đăng nhập).
- **Hongguo (phim ngắn)**: mở mục **Hongguo** → chọn bộ → chọn tập để tải. Khách được mở một số tập đầu của mỗi bộ; các tập khoá thuộc về app điện thoại của Hongguo.

## 4. Tải bằng trình duyệt khách (Lướt web)

Dùng khi dán link không ăn, đặc biệt là **Douyin**:

1. Vào mục **Lướt web**, mở tới trang có video, để video chạy vài giây.
2. Bấm nút **⬇ Tải video ở trang này** — app tự bắt luồng video của phiên khách và đưa vào hàng đợi tải.

## 5. Các mục khác

- **Thư viện**: xem các video đã tải, ảnh bìa được cắt tự động từ video; bấm để mở thư mục chứa file.
- **Đang tải**: hàng đợi (tối đa 5 video cùng lúc), tạm dừng / tải tiếp / huỷ từng mục.
- **Lịch sử**: danh sách tải thành công và lỗi, có thể xoá từng dòng hoặc xoá tất cả.
- **Tác giả**: lưu các tác giả/kênh hay tải để kiểm tra video mới.
- **Cài đặt**: thư mục tải, chất lượng mặc định, giao diện sáng/tối — mọi thay đổi được lưu ngay khi bấm, không cần nút Lưu.

## 6. Giới hạn đã biết

- **Xiaohongshu**: không tải được bằng phiên khách — nền tảng này bắt đăng nhập ở tầng máy chủ. VidHoa giữ nguyên tắc không đăng nhập nên không hỗ trợ nguồn này.
- **Nội dung VIP / khoá vùng** trên Tencent, iQIYI, MGTV, Youku, AcFun: có thể lỗi vì giới hạn của chính nền tảng.
- Chất lượng cao nhất phụ thuộc vào những gì nền tảng cho phiên khách xem (ví dụ phim bộ Bilibili tối đa 480p).

## 7. Sự cố thường gặp

| Hiện tượng | Cách xử lý |
|---|---|
| Dán link báo không nhận diện được | Kiểm tra link có đầy đủ không; với Kuaishou hãy dán link video cụ thể, với Douyin hãy dùng Lướt web |
| Tải xong nhưng file không xem được / hình lạ | Xoá file và tải lại; nếu vẫn lỗi, mở Issue kèm link video |
| Tải chậm hoặc đứt giữa chừng | Kiểm tra mạng; một số CDN ở Trung Quốc giới hạn tốc độ ngoài lãnh thổ |
| App báo cần tải lại công cụ phụ | Kiểm tra mạng rồi khởi động lại app, app sẽ tự tải lại ở lần chạy đầu |

Gặp lỗi khác: mở **Issue** trong repo này, kèm link video và ảnh chụp màn hình thông báo lỗi.
