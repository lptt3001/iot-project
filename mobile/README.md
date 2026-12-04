# PTIT Garden cho Android

Ứng dụng dùng tài khoản PTIT Garden và API Cloudflare Worker. Gồm Đăng nhập, Tổng quan, Cảnh báo, Tưới tiêu và Phun phòng trừ sâu. Thành viên xem dữ liệu và lịch sử. Worker kiểm tra quyền quản trị trước khi nhận lệnh bơm.

## Chạy ứng dụng

Từ thư mục `mobile`:

```powershell
flutter pub get
flutter analyze
flutter run
```

Mặc định app gọi `https://ptit-garden.hieunao96.workers.dev`. Để thử với Worker HTTPS riêng, thêm `--dart-define=GARDEN_API_ORIGIN=https://<worker-thu-nghiem>`. Nếu Gradle trên Windows báo không tìm thấy `GradleWrapperMain` khi dự án nằm trong đường dẫn có dấu, mở thư mục `mobile` qua một đường dẫn ngắn không dấu.

## Cấu hình Firebase

1. Trong [Firebase Console](https://console.firebase.google.com/), tạo hoặc chọn dự án thuộc tài khoản quản lý PTIT Garden. Thêm Android app có package **`vn.edu.ptit.ptit_garden`**. Tải `google-services.json` vào `mobile/android/app/`. Gradle tự áp dụng cấu hình khi file tồn tại.
2. Bật Firebase Cloud Messaging API (HTTP v1). Dùng một tài khoản dịch vụ có quyền **Firebase Cloud Messaging API Admin** trên dự án. Giữ khóa riêng ở secret của Worker.
3. Trong `infra/cloudflare`, áp dụng `mobile-push.sql` lên D1 sau khi đã có view `garden_alerts`. Dùng cấu hình Wrangler triển khai thực tế có đúng ID D1. Đặt `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` bằng `wrangler secret put` tương ứng rồi triển khai Worker. Xem hướng dẫn triển khai trong `infra/cloudflare/DEPLOY.md`.
4. Cài lại APK đã build với cấu hình Firebase lên điện thoại Android có Google Play. Đăng nhập, chọn **Tổng quan → Bật thông báo**, cấp quyền và chọn **Gửi thử**. Kiểm tra khi app đang mở và khi đưa về nền.
5. Trên môi trường thử, tạo một cảnh báo mới qua luồng cảm biến hoặc AI. Khi bấm thông báo từ nền hoặc khi app đã đóng, app mở chi tiết dựa trên ID cảnh báo trong D1. Nếu phải đăng nhập lại, app giữ ID để mở sau khi đăng nhập.

App gửi mã nhận FCM dưới dạng Firebase Installation ID (FID). Worker liên kết FID với tài khoản đăng nhập, hủy liên kết khi app đăng xuất và lưu tiến độ gửi cảnh báo trong D1. API gửi thử xác nhận Firebase đã tiếp nhận yêu cầu. Việc điện thoại thực sự hiển thị thông báo cần kiểm tra trên thiết bị.

## Xử lý cảnh báo sâu hại

- Thông báo sâu hại có **Chấp nhận phun** và **Từ chối** trên bản Android hỗ trợ nút thao tác. Bấm nút sẽ mở cảnh báo và yêu cầu xác nhận trong app. Người dùng cần đăng nhập. Chỉ admin được lưu quyết định.
- Mục **Phòng trừ sâu hại** có công tắc **Phun nước tự động**. Mặc định tắt. Khi bật, hệ thống chỉ xét cảnh báo sâu hại có ảnh mới trong 5 phút, phát sinh từ lúc bật. Mỗi lượt phun thử là 5 giây, nghỉ tối thiểu 15 phút và cần bộ điều khiển trực tuyến, không có lệnh bơm khác. Tắt chế độ hủy hoặc yêu cầu dừng lượt tự động còn hoạt động.
- Áp dụng `infra/cloudflare/spray-policy.sql` sau `pwa.sql` và `mobile-push.sql`. Đặt `SPRAY_ACTION_NOTIFICATIONS=1` để bản Android mới có thể đăng ký nhận cảnh báo với nút thao tác. Bản Android cũ tiếp tục nhận thông báo thông thường.
- Chỉ đặt `SPRAY_WATER_DEMO=1` khi bộ phun đã được kiểm tra với nước sạch và có `PUMP_DEVICE_TOKEN` kết nối đúng bộ điều khiển. Công tắc trong app vẫn cần admin chủ động bật. Giữ chế độ tự động tắt trong quá trình lắp và chạy thử phần cứng.

Chạy kiểm tra Worker và migration trên SQLite cục bộ với `node --test tests/mobile-worker.test.mjs` từ thư mục gốc sau khi cài dependencies trong `infra/cloudflare`.
