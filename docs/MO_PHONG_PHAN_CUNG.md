# Mô phỏng phần cứng PTIT Garden

Bản demo dùng chính web Cloudflare của dự án với Worker và D1 cục bộ. Trạm ảo gửi số đo qua HTTP, camera ảo trả một ảnh JPEG mẫu của dự án và bộ bơm ảo phản hồi bằng hợp đồng API của ESP32. Dữ liệu demo nằm trong `.runtime/hardware-demo` và trang hiển thị nhãn **Mô phỏng phần cứng**.

## Chạy và trình bày

Từ thư mục gốc, với Python 3, Node.js và Wrangler hoặc npm/npx:

```powershell
python scripts/hardware_demo.py --verify
```

Mở <http://localhost:8791/login>. Tài khoản demo là `garden`, mật khẩu `ptit-demo-2026`. Dừng bằng Ctrl+C nếu chạy từ terminal. Dùng `--scenario wet` để trình diễn khóa phun theo mưa. Kịch bản mặc định `humid` dùng ngưỡng một phút trong D1 cục bộ để lên cảnh báo ngay khi trình bày.

1. Xem số đo cập nhật ở **Tổng quan** và cảnh báo ẩm trong **Cảnh báo**.
2. Vào **Tưới tiêu**, bấm **Bật bơm**. Bộ bơm ảo tự tắt sau 5 giây và lịch sử ghi kết quả.
3. Vào **Phòng trừ sâu hại**, mở phần **Thời lượng**, chọn 15 giây và bấm **Bật bơm**. Xác nhận dùng nước sạch. Bấm **Tắt bơm** khi đang chạy để thấy trạng thái chuyển từ yêu cầu dừng sang thiết bị xác nhận.
4. Vào **Camera** và gửi lệnh chụp từ trạm. Camera ảo nhận lệnh và gửi JPEG mẫu lên thư viện.
5. Cờ `--verify` chạy bơm Python với các mẫu khô rồi ướt để kiểm tra relay ảo dừng, từ chối lệnh phun mới, số đo thời gian bật và khoản nước theo mã lượt.

## Firmware và mạch thử

| Thành phần | Thiết kế |
| --- | --- |
| ESP32-CAM | Firmware `firmware/ptit_cloud_camera` đọc cảm biến, gửi số đo và ảnh, nhận lệnh chụp. |
| ESP32 DevKit | Firmware `firmware/ptit_pump_controller` hỏi lệnh khoảng mỗi giây, nhận tối đa một lượt hoạt động và xác nhận chạy, hoàn thành hoặc dừng. Hồ sơ thiết bị thật dùng HTTPS và CA tin cậy. |
| Một đầu ra | GPIO25 → điện trở 220 Ω → LED đại diện relay tưới và phun. Cathode về GND. Công tắc GPIO14 chọn 3,3 V (khô) hoặc GND (ướt). |
| Chuyển sang thiết bị thật | Dùng `pump_config.h` riêng theo mẫu, kiểm tra trước trên LED, sau đó nối ngõ điều khiển công suất theo mạch và nguồn của bơm. |

## Kết nối bo bơm trên Windows

1. Dùng một relay cho cả hai chế độ. Cấu hình DevKit của dự án dùng GPIO4 làm tín hiệu điều khiển relay và GPIO14 đọc tín hiệu mưa. Đối chiếu `pump_config.h` trên bo của bạn. Kiểm tra đầu ra bằng LED trước khi thử bơm với nước sạch.
2. Chỉ cắm USB của bo bơm, dùng cáp truyền dữ liệu rồi chạy `pwsh -File scripts/flash_pump_firmware.ps1` từ thư mục gốc. Lệnh tự chọn cổng khi chỉ thấy một cổng USB. Dùng `-Port COMx` nếu có nhiều bo đang cắm. Firmware dùng Wi-Fi, địa chỉ Worker và token đã lưu trong `pump_config.h`.
3. Mở **Tưới tiêu** trên web. Khi thấy **Bộ bơm đã kết nối**, bấm **Bật bơm** hoặc **Tắt bơm**. Serial Monitor ở 115200 baud ghi riêng dòng `PUMP /pumps/poll: HTTP (200)` để nhận biết tín hiệu của bộ bơm.

## ESP32-CAM dùng một file tổng

Mở [sketch tổng v7](../firmware/PTIT_Garden_ESP32CAM_Tong/PTIT_Garden_ESP32CAM_Tong.ino) trong Arduino IDE và chọn **AI Thinker ESP32-CAM**. Cài ArduinoJson 7, DHT sensor library và Adafruit Unified Sensor. Điền tên và mật khẩu Wi-Fi, token trạm và token bộ bơm trong bản sao riêng. Địa chỉ Worker và mã trạm có thể sửa theo hệ thống của nhóm.

Sketch dùng GPIO4 cho relay, GPIO14 cho cảm biến mưa (`1` khô, `0` ướt) và GPIO2 cho cảm biến đất. GPIO4 cũng điều khiển đèn flash trắng trên bo. Sau khi nạp, mở Serial Monitor ở 115200 baud và tìm dòng `PTIT CAM + PUMP v7`.

Đèn bẫy nối GPIO12, mặc định kích mức cao. Với LED nhỏ, nối GPIO12 qua điện trở hạn dòng đến LED rồi về GND. Với đèn dùng nguồn riêng, dùng mạch công suất tương thích tín hiệu 3,3 V và giữ GPIO12 ở mức thấp khi khởi động. Đèn đỏ trên bo được giữ tắt.

Đặt lịch trong **Camera & nhận diện → Hẹn giờ đèn bẫy**. Chờ web báo **ESP32 đã lưu lịch**, rồi tắt Wi-Fi nhưng giữ nguồn ESP32 để kiểm tra cả giờ bật và giờ tắt. Lịch vẫn lưu sau khi mất nguồn. Sau khi cấp nguồn lại, ESP32 cần đồng bộ giờ trước khi chạy lịch nếu đồng hồ đã mất giờ.

V7 gửi thời gian relay đã bật cùng các lần báo đang chạy. Nếu trạm khởi động lại giữa lượt, web trừ tạm theo mốc đã gửi và thay bằng số cuối cùng nếu thiết bị gửi được báo cáo kết thúc. Dòng `ESP32 reset reason` trong Serial Monitor giúp kiểm tra nguyên nhân khởi động lại.

## Chạy đúng firmware trên Wokwi

Cài ESP32 Arduino core và ArduinoJson 7, chạy `scripts/build_pump_firmware.ps1 -Wokwi`. Mở thư mục `firmware/ptit_pump_controller` trong Wokwi for VS Code. Sơ đồ và cấu hình có sẵn trong `diagram.json` và `wokwi.toml`.

Khởi động lại demo với `python scripts/hardware_demo.py --external-pump` ở cổng mặc định 8791. Bật Wokwi Private IoT Gateway để firmware vào Wi-Fi `Wokwi-GUEST` và gọi `host.wokwi.internal:8791`. Lúc này LED trong mạch ảo sẽ biểu diễn lệnh từ web. Chế độ chạy mặc định dùng bơm Python nên không cần Wokwi hay thiết bị thật. [Tài liệu mạng Wokwi](https://docs.wokwi.com/guides/esp32-wifi).

GPIO14 ở mức `1` khi khô và `0` khi ướt hoặc rút cảm biến. Chọn khô và tạo lượt phun 15 giây. Khi LED sáng, chuyển công tắc sang ướt. Firmware theo dõi GPIO14 bằng bộ định thời 10 ms riêng với HTTP, cắt đầu ra và báo `LOCAL_RAIN` cùng thời gian relay bật cho Worker. Có thể lặp bài thử ở chế độ tưới để kiểm tra công tắc mưa không chặn tưới.

## Kiểm tra trên bàn với nước sạch

Đo đầu ra relay ở lúc khởi động, khi chạy và khi tắt. Xác nhận đồng thời mức GPIO14 trên bo camera gửi số đo và trên bo điều khiển relay. Với hai bo, dùng sơ đồ đi dây có chung GND và tín hiệu DO tương thích 3,3 V, hoặc hai ngõ đo độc lập theo thiết kế của nhóm. Khi bắt đầu từ cảnh báo, lưu mã cảnh báo, mã lượt, giờ làm ướt, trạng thái relay, `actual_on_ms` và lượng nước đo bằng cốc hứng. Đo một lượt cùng cấu hình ống, nguồn và béc để nhập hiệu chuẩn. Ghi thời gian phản ứng và khoảng phun đo được ở riêng biên bản thử thiết bị thật.
