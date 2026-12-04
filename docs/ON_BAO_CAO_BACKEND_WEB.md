# Ôn bảo vệ backend PTIT Garden

Tài liệu ôn cho buổi báo cáo ngày 10/11/2026. Đối chiếu mã nguồn bản web trong dự án ngày 09/11/2026. Trọng tâm là hiểu nguyên lý, mở đúng hàm và giải thích được hành vi đang triển khai. Không cần thuộc toàn bộ mã nguồn.

## 1. Câu giới thiệu phần backend trong 40 giây

“Em phụ trách phần backend của hệ thống. Backend dùng JavaScript trên Cloudflare Workers, tiếp nhận số đo JSON và ảnh JPEG từ ESP32-CAM qua HTTPS. Em tổ chức các bước xác thực, kiểm tra dữ liệu, lưu D1 và cung cấp API cho dashboard. Phần này còn quản lý lệnh chụp, trạng thái đèn, tác vụ AI, quy tắc theo dõi và hàng đợi gửi Telegram. Thiết bị đo và chụp; frontend hiển thị; backend nối các thành phần và kiểm soát dữ liệu.”

Đây là cách mô tả vai trò đã nêu trong nhóm. Khi được hỏi ai viết hoặc huấn luyện phần cụ thể, trả lời theo công việc thực tế, không nhận thay phần của thành viên khác.

## 2. Các khái niệm phải hiểu trước khi đọc code

| Từ | Cách hiểu trong dự án |
|---|---|
| Frontend | Phần chạy trên trình duyệt: trang, nút, biểu đồ, hiển thị ảnh và thao tác người dùng |
| Firmware | Chương trình chạy trên ESP32-CAM, viết bằng C/C++ |
| Backend | Mã nhận yêu cầu, kiểm tra, thực hiện nghiệp vụ, lưu/đọc dữ liệu và trả kết quả |
| API | Những địa chỉ và quy tắc để các phần mềm trao đổi với backend |
| Endpoint | Một địa chỉ API cụ thể, ví dụ `/api/history` |
| Request | Yêu cầu gửi đến backend: phương thức, đường dẫn, header, nội dung |
| Response | Kết quả backend trả lại: mã HTTP, header và nội dung |
| JSON | Cách biểu diễn dữ liệu bằng cặp tên và giá trị, không phải cơ sở dữ liệu |
| SQL | Ngôn ngữ truy vấn cơ sở dữ liệu |
| D1 | Cơ sở dữ liệu do Cloudflare quản lý, dùng ngữ nghĩa SQL của SQLite |
| Workers | Nơi Cloudflare chạy mã backend của dự án khi có yêu cầu hoặc sự kiện theo lịch |
| Serverless | Nhóm không tự quản lý một máy chủ luôn bật; vẫn có máy chủ do nhà cung cấp vận hành |
| Authentication | Xác minh ai đang gọi: thiết bị hay tài khoản nào |
| Authorization | Xác định người đã xác thực được phép thực hiện thao tác gì |
| Polling | Bên gọi chủ động hỏi lại theo chu kỳ |
| Cron | Lịch kích hoạt tác vụ tự động |
| UUID | Định danh dùng cho mẫu, ảnh, lệnh hoặc phiên xử lý |
| Queue | Danh sách công việc đang chờ. Ở đây được lưu bằng các bảng D1 |
| Retry | Thử lại khi lỗi phù hợp; phải có giới hạn và khoảng chờ |
| Deduplication | Tránh tạo lại bản ghi/sự kiện đã tồn tại khi nhận lặp |
| Lease | Quyền xử lý tạm thời một công việc, có token và thời điểm hết hạn |
| Revision | Số phiên bản của thiết lập/lệnh để phát hiện hai phiên sửa cùng lúc |
| Transaction | Nhóm thao tác dữ liệu cùng thành công hoặc được hoàn tác khi thất bại |

Một API đơn giản: trình duyệt gửi `GET /api/history?hours=1`, backend kiểm tra phiên rồi đọc số đo trong D1 và trả JSON. Frontend nhận JSON để vẽ biểu đồ.

## 3. Hiểu hệ thống bằng một mẫu đo 28 độ

1. DHT11 cung cấp nhiệt độ cho firmware. Firmware tạo JSON, UUID và thời điểm UTC.
2. ESP32-CAM gửi `POST /device/v1/station-001/telemetry`, kèm `Authorization: Bearer ...`.
3. `worker.js` xác định tuyến và phương thức, rồi gọi `authenticateDevice()`.
4. `readBody()` kiểm tra loại nội dung và giới hạn dung lượng, đọc byte dữ liệu.
5. `parseTelemetry()` phân tích JSON và kiểm tra hợp đồng.
6. `receiveTelemetry()` ghi vào bảng `telemetry` bằng truy vấn có tham số.
7. D1 không chèn thêm nếu cùng `message_id` đã tồn tại.
8. Web gọi `/api/dashboard`; `dashboardData()` lấy mẫu gần nhất và trả về frontend.
9. Frontend hiển thị 28°C. Ở chế độ cloud, nó làm mới dữ liệu khoảng 15 giây/lần khi trang đang hiển thị.

```json
{
  "schema_version": 1,
  "device_id": "station-001",
  "farm_id": "farm-demo",
  "message_id": "80c22fd6-4b47-4a42-9976-0eb0d9608861",
  "observed_at": "2026-11-09T12:00:00Z",
  "measurements": {
    "temperature_c": 28.0,
    "air_humidity_pct": 76.0,
    "soil_raw": 2400,
    "light_do": 1,
    "rain_do": 1
  }
}
```

Đây là ví dụ cấu trúc. Firmware phải tạo thời gian và UUID thực tế. `soil_raw: 2400` nghĩa là ADC thô, không phải 24% hoặc 58% nước trong đất.

`observed_at` là lúc đo, còn `received_at` là lúc máy chủ nhận. Ví dụ mẫu đo lúc 19:00 nhưng nhận lúc 19:03: việc lưu hai thời điểm giúp biết mẫu đã bị chậm ba phút. Khi theo dõi điều kiện liên tục, code áp dụng yêu cầu độ mới chặt hơn cửa sổ tiếp nhận bảy ngày.

## 4. Mở worker.js và giải thích từng phần

File: `infra/cloudflare/src/worker.js`.

### 4.1 Điểm vào của backend

- Dòng 500: `export default` cung cấp các handler của Worker.
- Dòng 501: `fetch(request, env, ctx)` nhận yêu cầu HTTP và gọi `handle()`.
- Dòng 292: `handle()` phân tuyến theo đường dẫn và phương thức.
- Dòng 514: `scheduled()` xử lý các sự kiện theo lịch.

Có hai nghĩa khác nhau của từ fetch: `fetch` trong `export default` là handler khi người khác gọi Worker; `fetch(...)` dùng để backend gửi yêu cầu ra dịch vụ khác, ví dụ Telegram.

Ba tham số cần biết:

- `request`: địa chỉ API, phương thức, header và body gửi đến.
- `env`: những tài nguyên/cấu hình được Cloudflare cấp. `env.DB` là D1, `env.ASSETS` là tài nguyên web, `env.BROWSER` là Browser Run. Các secret cũng được đọc từ env.
- `ctx`: ngữ cảnh thực thi. `ctx.waitUntil()` cho phép tác vụ phù hợp tiếp tục sau khi đã trả response. Nó có giới hạn và không tự biến công việc thành hàng đợi bền vững.

### 4.2 Xác thực thiết bị

Dòng 102, `authenticateDevice()`: đọc Bearer token trong header và đối chiếu với secret của backend. Token sai trả 401. HTTPS bảo vệ đường truyền; token xác định thiết bị được phép gọi.

Không nhầm SHA-256 trong đoạn so token với thuật toán băm mật khẩu thành viên. Mật khẩu thành viên được xử lý riêng trong `dashboard-auth.js`.

### 4.3 Kiểm tra dữ liệu

Dòng 123, `readBody()`: kiểm tra Content-Type và đọc body trong giới hạn. Nó kiểm tra cả dung lượng khai báo lẫn dung lượng byte thực nhận.

Dòng 158, `parseTelemetry()`: kiểm tra đối tượng JSON, tên trường, station/farm, schema_version, UUID và timestamp; kiểm tra các số đo đúng miền giá trị. Số đo có thể thiếu một cảm biến nếu vẫn có trường hợp lệ; không được thay lỗi đo thành một số 0 có vẻ hợp lệ.

Các mốc trong code: JSON telemetry tối đa 16 KiB; nhiệt độ nhận ở lớp API từ -40 đến 125°C; RH từ 0 đến 100; ADC nguyên từ 0 đến 4095; DO chỉ 0 hoặc 1; mẫu cũ tối đa bảy ngày và không quá năm phút trong tương lai. Đây là kiểm tra tiếp nhận. Luật theo dõi DHT11 còn giới hạn 0–50°C và 20–90% RH.

### 4.4 Ghi dữ liệu và chống trùng

Dòng 185, `receiveTelemetry()` chứa phần trọng tâm:

```javascript
const insert = db.prepare(`INSERT INTO telemetry
  (message_id, observed_at, received_at, measurements, battery_v, rssi_dbm)
  VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING`)
  .bind(data.message_id.toLowerCase(), data.observed, now,
    JSON.stringify(data.measurements), data.battery_v ?? null,
    data.rssi_dbm ?? null);
const result = await insert.run();
```

- `prepare`: chuẩn bị câu SQL, đặt `?` ở nơi cần truyền giá trị.
- `bind`: gắn giá trị vào các tham số. Dữ liệu được tách khỏi cấu trúc câu SQL, giảm nguy cơ SQL injection.
- `run`: thực hiện câu lệnh thay đổi dữ liệu.
- `await`: đợi thao tác bất đồng bộ hoàn thành trước khi dùng kết quả.
- `?? null`: nếu không có giá trị thì lưu thiếu dữ liệu dưới dạng null, không tự biến thành 0.
- `JSON.stringify`: đổi đối tượng measurements thành chuỗi JSON để lưu trong cột TEXT có kiểm tra JSON hợp lệ.
- `ON CONFLICT`: cùng UUID đã có thì không thêm dòng nữa.
- `result.meta.changes`: cho biết có dòng mới được ghi hay không.

Thầy hỏi: “Gửi lại 10 lần có thành 10 dòng không?”

Trả lời: “Nếu là cùng mẫu và giữ nguyên message_id thì D1 chỉ giữ một dòng vì message_id là khóa chính và INSERT dùng ON CONFLICT DO NOTHING. Mẫu đo mới cần ID mới.”

### 4.5 Nhận ảnh

Dòng 206, `receiveImage()`: nhận JPEG tối đa 512 KiB, kiểm tra dấu JPEG, gọi `cameraImageInsert()` và bộ dọn ảnh trong một batch D1. Ảnh lưu thành BLOB trong D1, không phải đường dẫn tới một kho R2 đang được triển khai.

Kiểm tra dấu đầu/cuối JPEG là sàng lọc định dạng, chưa bảo đảm ảnh chứa côn trùng hay đã đọc được hoàn chỉnh mọi JPEG. Đường lưu kết quả phân tích từ trình duyệt còn kiểm tra kích thước JPEG đã lưu.

### 4.6 API cho người dùng

Từ dòng 403: kiểm tra session; dòng 411: kiểm tra quyền thao tác; dòng 417: kiểm tra yêu cầu ghi cùng nguồn. Từ dòng 475: switch gọi từng module dữ liệu.

Không chỉ ẩn nút trên frontend. Backend phải chặn người không có quyền kể cả khi họ tự gửi HTTP request.

## 5. Cơ sở dữ liệu cần nắm

`infra/cloudflare/schema.sql` khai báo `telemetry` và `images`. Các file SQL khác bổ sung chức năng bằng migration, nghĩa là thay đổi cấu trúc theo từng phiên bản.

| Bảng | Vai trò | Điểm thầy dễ hỏi |
|---|---|---|
| telemetry | Lưu số đo và hai thời điểm | message_id là khóa chính, chống trùng |
| images | Lưu JPEG và nguồn ảnh | BLOB, 512 KiB, deleted_at, người yêu cầu |
| camera_requests | Theo dõi lệnh chụp | queued, sent, succeeded, failed |
| image_analysis | Hàng đợi và kết quả AI | lease_token, attempts, next_attempt_at |
| daily_captures | Một yêu cầu chụp theo ngày | day là khóa chính để chống trùng lịch |
| observation_profile | Hồ sơ cây đang chọn | Một trạm chỉ theo dõi một hồ sơ tại một thời điểm |
| observation_rules | Ngưỡng riêng của từng cây | Khóa gồm crop_id và id, có revision |
| plant_health_alerts | Lịch sử nhắc kiểm tra | event_key duy nhất, xác nhận và đã đọc |
| telegram_recipients | Người nhận thông báo | Chủ tài khoản, trạng thái bật/tạm dừng/chặn |
| telegram_deliveries | Từng sự kiện gửi cho từng người | Khóa ghép event_key và recipient_id |
| dashboard_accounts | Tài khoản thành viên | password_verifier và thời điểm duyệt |
| dashboard_sessions và dashboard_member_sessions | Phiên đăng nhập | Hash token và thời hạn |

Index giúp truy vấn theo trường thường dùng nhanh hơn, ví dụ tìm mẫu gần nhất theo observed_at. Index tăng chi phí ghi/lưu nên cần chọn theo truy vấn, không thêm tùy ý.

Foreign key liên kết bản ghi có quan hệ. Ví dụ kết quả AI thuộc một ảnh. Cần phân biệt ràng buộc FK thật trong schema và liên hệ nghiệp vụ do code xử lý.

D1 hiện có cấu hình tiếp nhận một station. Vì vậy bảng telemetry chưa có cột device_id cho từng dòng. Khi mở rộng nhiều trạm phải thêm định danh, ràng buộc và bộ lọc quyền theo trạm/vườn; không thể chỉ thêm một hình trạm trên giao diện.

## 6. Năm luồng backend phải kể được

### Luồng A: Xem biểu đồ

Web gọi `/api/history?hours=1`, backend kiểm tra phiên và tham số rồi lấy dữ liệu D1. `dashboard-data.js` dùng các khoảng thời gian: một phút cho cửa sổ đến sáu giờ, 15 phút cho cửa sổ đến 48 giờ và 60 phút cho cửa sổ lớn hơn. Mỗi khoảng lấy mẫu gần nhất, không tính trung bình. `/api/export.csv` dùng cùng cách chọn mẫu.

Mã chứng minh: `dashboard-data.js` dòng 90 `samplesInWindow()`, dòng 115 `historyData()` và dòng 166 `csvData()`.

### Luồng B: Bấm chụp ảnh

1. Quản trị viên bấm chụp, web gửi POST `/api/camera/requests`.
2. Backend kiểm tra quyền, trạng thái trạm đã polling gần đây và yêu cầu đang mở.
3. Tạo một lệnh có UUID, trạng thái queued, thời hạn 90 giây; trả HTTP 202.
4. ESP32 chủ động GET `/device/v1/station-001/camera/next` khoảng năm giây/lần khi có mạng.
5. Backend chuyển lệnh sang sent. Firmware kiểm tra mưa, chụp rồi PUT JPEG với cùng ID.
6. Trigger `camera_request_on_image` cập nhật lệnh thành succeeded nếu đúng lệnh còn hạn.
7. Hết hạn khi chưa nhận lệnh: offline; đã nhận mà chưa hoàn tất: timeout. Firmware cũng có thể báo rain, camera hoặc upload.

Vì thiết bị chủ động hỏi cloud, không cần máy chủ mở kết nối trực tiếp vào IP riêng của ESP32 trong mạng Wi-Fi.

Mã chứng minh: `camera-requests.js` dòng 31, 82; `camera-requests.sql` dòng 20; firmware `pollManualCapture()`.

### Luồng C: Bật tắt LED

Web PUT `/api/led` để lưu desired_on và revision. Firmware GET `/device/v1/station-001/led`, áp dụng mức GPIO, rồi POST xác nhận. Backend chỉ ghi xác nhận nếu khớp revision và trạng thái mong muốn.

Thầy hỏi: “Web hiện bật mà đèn chưa sáng thì sao?”

Trả lời: “Em phân biệt lệnh mong muốn với trạng thái mạch xác nhận. Khi chưa xác nhận, web báo đang chờ. Xác nhận GPIO vẫn chưa đo được độ sáng thực tế của LED.”

Mã chứng minh: `led-control.js` dòng 16 `setLed()`, dòng 36 `confirmLed()`.

### Luồng D: Phân tích AI và lưu kết quả

Ảnh camera mới được INSERT vào images. Trigger `image_analysis_on_camera_image` thêm một dòng queued. Cron gọi `runAutomaticAnalysis()`, lấy khóa/lease và chọn công việc đến hạn. `inferInCloud()` mở Browser Run, trang xử lý dùng ONNX Runtime Web chạy model. Backend kiểm tra cấu trúc kết quả, lưu vào D1 và xét tạo sự kiện theo ngưỡng đã lưu.

Nếu AI lỗi, trạng thái phải là chờ thử lại hoặc thất bại; không được thay lỗi bằng “0 côn trùng”. Nếu hết hạn mức hoặc 429, mã hiện tại dời lần thử mà không tiêu hao như một lần suy luận lỗi thông thường.

Mã hiện tại còn có browser recovery: khi quản trị viên mở web, trình duyệt có thể nhận công việc, chạy cùng model và gửi kết quả về qua claim/complete/fail. Backend xác minh quyền, lease, model_version và kích thước ảnh trước khi lưu. Tính năng này cần trình duyệt đang mở; không loại bỏ hạn mức của luồng cloud khi mọi trình duyệt đều tắt.

Mã chứng minh: `automation.js` dòng 70, 86, 103, 138; `photo-analysis.js` dòng 26, 44; `infra/cloudflare/dashboard/app.js` vùng `runBrowserAssist`.

Cloudflare Worker ở backend và Web Worker ở trình duyệt là hai khái niệm khác nhau. Web Worker giúp chạy phần việc nặng tách khỏi luồng giao diện. Cloudflare Worker điều phối API và công việc. Browser Run cung cấp trình duyệt trên cloud để dùng cùng bộ suy luận.

### Luồng E: Cảnh báo và gửi Telegram

Luật cảm biến xét số đo hợp lệ, điều kiện nhiệt/ẩm hoặc đất, thời gian duy trì và khoảng nghỉ. Luật ảnh xét từng loài được bật với ngưỡng của hồ sơ cây gắn với ảnh. Các loài không được cộng gộp để tự vượt ngưỡng của một loài khác.

Sự kiện đã lưu được fan out thành các dòng telegram_deliveries cho những người nhận hợp lệ. `flushDeliveries()` lấy công việc, gọi Bot API và lưu message_id nếu nhận được phản hồi đúng chat, đúng bot. Một người chặn bot không làm dừng những người còn lại. Gửi thử là sự kiện test riêng.

Chống tạo trùng trong DB không bảo đảm tuyệt đối Telegram không gửi trùng sau một timeout mơ hồ: dịch vụ có thể đã gửi nhưng phản hồi chưa về được. Không hứa exactly-once đầu cuối.

Mã chứng minh: `observation-alerts.js` dòng 72, 105; `plant-health.js` dòng 5; `telegram-recipients.js` dòng 132, 190.

## 7. Xác thực và bảo mật trả lời thế nào

Thầy: “Ai cũng biết API thì gửi dữ liệu giả được không?”

“Tuyến thiết bị yêu cầu Bearer token đúng. Sau đó backend vẫn kiểm tra station, schema, thời gian và miền giá trị. Token bị lộ vẫn là rủi ro cần thu hồi/thay, nên bí mật không được công khai cùng mã nguồn.”

Thầy: “Thiết bị và người dùng đăng nhập giống nhau không?”

“Thiết bị dùng token riêng. Người dùng đăng nhập bằng tài khoản, sau đó dùng cookie phiên để gọi API. Backend kiểm tra role, không chỉ kiểm tra có đăng nhập hay chưa.”

Thầy: “Có dùng JWT không?”

“Mã hiện tại dùng token phiên ngẫu nhiên, lưu dạng hash trong D1, thời hạn 12 giờ; không phải JWT. Cookie có HttpOnly, Secure và SameSite=Lax.”

Thầy: “Mật khẩu lưu ở đâu?”

“Tài khoản admin lấy cấu hình bí mật của Worker. Tài khoản thành viên lưu password_verifier với salt; code dùng HMAC với pepper rồi PBKDF2-SHA256. Không lưu nguyên văn mật khẩu thành viên trong bảng.”

Thầy: “Chặn SQL injection bằng gì?”

“Em dùng truy vấn có tham số prepare/bind. Phần giá trị do người dùng gửi không được ghép thẳng vào cấu trúc SQL. Một số đoạn chọn tên cột/lọc từ tập giá trị cố định cần kiểm tra riêng.”

Thầy: “Đăng nhập đúng rồi có được sửa mọi thứ không?”

“Không. Backend phân quyền admin/member. Phần lớn thao tác ghi cần admin; chức năng ghép nối Telegram cho thành viên có kiểm tra quyền sở hữu riêng.”

Thầy: “Chặn yêu cầu ghi từ trang khác ở đâu?”

“verifyDashboardWrite trong worker.js kiểm tra Origin khi có và yêu cầu header X-Garden-Request bằng 1. Nó đi cùng cơ chế cookie và kiểm tra phiên, không thay cho xác thực.”

Không mở .env, .secrets hoặc cloud_config.h thật để giải thích trước lớp. Dùng file example và chỉ tên biến.

## 8. Những câu backend thầy dễ hỏi

### Vì sao dùng Cloudflare Workers và D1?

“Quy mô nguyên mẫu hiện có một trạm. Workers cung cấp API HTTPS và tác vụ lịch, D1 tích hợp lưu dữ liệu nên nhóm giảm phần vận hành máy chủ. Đổi lại, phải quản lý hạn mức, thời gian xử lý và chính sách lưu. Em chưa khẳng định kiến trúc này tối ưu cho mọi quy mô.”

### Có dùng Express hoặc FastAPI trên bản chính thức không?

“Backend chính thức trong infra/cloudflare/src là JavaScript theo Worker handler, không khởi chạy một Express/FastAPI server. Điểm vào được khai báo trong wrangler.jsonc.”

### Dữ liệu web có thời gian thực không?

“Bản cloud dùng polling khoảng 15 giây khi trang đang hiển thị. Thiết bị lấy mẫu khoảng 10 giây, nên có độ trễ. Bản web này không dùng WebSocket cho luồng cập nhật chính.”

### Nếu ngắt Internet thì chuyện gì xảy ra?

“Trạm không gửi và không nhận lệnh mới trong lúc mất kết nối. Firmware có reconnect và thử lại phần chờ trong RAM với giới hạn. Mất nguồn có thể làm mất phần chưa gửi. Web cần thể hiện dữ liệu cũ và các luật liên tục không được tính qua đoạn mất mẫu.”

### Tại sao cần hàng đợi?

“Nhận ảnh, chạy model và gửi tin có thời gian/lỗi khác nhau. Lưu công việc vào D1 giúp tách các bước, theo dõi trạng thái và thử lại. Hàng đợi ở đây là bảng SQL, không phải đã cấu hình sản phẩm Cloudflare Queues.”

### Lease giải quyết vấn đề gì?

“Nó cấp quyền xử lý một công việc trong thời gian hữu hạn. Khi lưu kết quả phải đưa đúng token và công việc còn hợp lệ. Cách này hạn chế hai phiên cùng xử lý hoặc phiên cũ ghi đè kết quả mới. Hết lease có thể cho phép phục hồi công việc.”

### Vì sao lưu kết quả AI và cảnh báo cùng giao dịch?

“Để tránh có kết quả mà thiếu sự kiện tương ứng, hoặc tạo cảnh báo từ ảnh đã bị xóa/lệnh đã đổi. persistAnalysisResult dùng db.batch; truy vấn cảnh báo còn kiểm tra lease, ảnh và rule ngay trong bước lưu.”

### Vì sao AI nhiều khung nhưng không có Telegram?

“Cần kiểm tra ảnh có được lưu thành công không, hồ sơ cây gắn với ảnh, loài nào được bật, từng loài có đạt ngưỡng không, ảnh có cũ hơn lần đổi luật không và người nhận có đang bật không. Nhóm unknown mặc định không bật. Nhiều khung chung không tự tạo cảnh báo loài.”

### Nếu thầy hỏi chụp ngay nhưng không có ảnh?

“Em kiểm tra lần polling camera gần nhất, trạng thái queued hay sent, hạn 90 giây và error_code. Nếu rain thì đầu dò báo ướt; nếu offline là chưa nhận lệnh; timeout là đã nhận nhưng chưa hoàn tất đúng hạn. Sau đó kiểm tra nguồn, Wi-Fi, camera và log phù hợp.”

### Web báo trạm online bằng gì?

“Dashboard xét received_at của mẫu gần nhất trong 45 giây. Camera còn có camera_poll_presence để kiểm tra khả năng nhận lệnh. Hai tín hiệu khác nhau: gửi được cảm biến chưa tự chứng minh firmware có hỗ trợ nhận lệnh chụp.”

### Hai người cùng bật tắt đèn hoặc đổi ngưỡng thì sao?

“Client gửi revision đang xem. UPDATE chỉ thành công nếu revision khớp rồi tăng số phiên bản. Phiên dùng dữ liệu cũ nhận 409 và phải tải lại.”

### Vì sao không giữ mọi ảnh mãi?

“Bản này chọn lưu ngắn hạn: số đo khoảng bảy ngày, 100 ảnh hoạt động; bộ dọn quản lý riêng thùng rác. Đây là chính sách ứng dụng. Nếu cần lịch sử vụ trồng dài thì phải bổ sung lưu trữ và sao lưu phù hợp.”

### Có mở rộng 100 trạm ngay được không?

“Code cloud hiện ràng buộc station-001. Cần registry/token riêng theo trạm, thêm device_id và index vào dữ liệu, phân quyền theo vườn, phân chia lịch xử lý ảnh và kiểm tra tải/hạn mức. Em chưa có phép đo đủ để cam kết 100 trạm.”

### Cron nào tạo lịch chụp bảy giờ sáng?

“wrangler.jsonc khai báo cron mỗi giờ và mỗi năm phút theo UTC. scheduled gọi scheduleMorningCapture; hàm tự đổi UTC+7, kiểm tra cửa sổ 07:00–07:15 và khóa ngày trong daily_captures. Nhờ vậy các lần kích hoạt trùng không tạo hai lệnh cùng ngày.”

### 202 khác 200 thế nào?

“200 thường là yêu cầu đã xử lý và trả kết quả. 202 là đã tiếp nhận công việc, còn chụp ảnh diễn ra sau nên phải hỏi trạng thái. 204 ở tuyến lấy lệnh nghĩa là chưa có lệnh để trả.”

### 401, 403, 409, 413, 422, 429 nghĩa là gì?

“401 chưa xác thực hoặc phiên không hợp lệ. 403 đã nhận diện nhưng không có quyền hoặc nguồn yêu cầu bị chặn. 409 xung đột như lệnh đang chạy hoặc revision cũ. 413 nội dung quá lớn. 422 dữ liệu không hợp lệ. 429 vượt giới hạn tần suất. 503 dịch vụ tạm không xử lý được.”

### Các bài test có chứng minh hệ thống chạy tốt ngoài vườn không?

“Test tự động chứng minh những tình huống đã kiểm tra, nhiều bài dùng SQLite trong bộ nhớ và mock dịch vụ để không gửi Telegram thật. Hồ sơ 63 bài là kết quả đã ghi tại thời điểm đó. Em không coi nó là kiểm chứng phần cứng chạy dài ngày hay độ chính xác thực địa của AI.”

## 9. Các phần khác chỉ cần nắm đến mức này

### Thiết bị

ESP32-CAM chạy C/C++. DHT11 IO13; ánh sáng DO IO15; mưa DO IO14; đất AO IO2; LED ngoài IO12. Cảm biến chính mỗi 10 giây, đất mỗi 60 giây, hỏi lệnh khoảng 5 giây. Đất IO2 thuộc ADC2 nên phải dừng Wi-Fi khi đọc. Chụp theo sự kiện sáng sang tối và khô; chụp từ web cho phép sáng hoặc tối nhưng vẫn chặn khi mưa. Không tự nói “cứ 30 phút chụp” vì đó không phải logic firmware Wi-Fi đang dùng.

### Frontend

HTML tạo cấu trúc, CSS tạo bố cục, JavaScript xử lý thao tác và gọi API. Nguồn dùng chung có ở app/static; bản cloud có các override trong infra/cloudflare/dashboard. build_cloudflare_assets.py kết hợp chúng vào .build/dashboard-assets. Mã cloud dùng polling 15 giây. Không xem việc có hàm connectSocket trong file là bằng chứng cloud đang dùng WebSocket: phải đọc nhánh boot/cloudMode.

### AI

Detector P2 tìm đối tượng; bộ sáu loài gợi ý nhãn. ONNX là định dạng model đã xuất; ONNX Runtime Web thực thi model bằng WASM. Huấn luyện diễn ra ở bước chuẩn bị model, không xảy ra mỗi lần người dùng mở web.

Ngưỡng detector 0,075 khác ngưỡng loài 0,70 và margin 0,15. Margin là chênh lệch điểm giữa các lớp đứng đầu trong bước gợi ý, không phải số lượng côn trùng. NMS gộp khung trùng/chồng lấn để giảm đếm lặp.

Recall 79,7% = TP/(TP+FN). Precision 21,7% = TP/(TP+FP). Ở phép đo này TP=1.949, FP=7.037, FN=496, trên 197 ảnh test mô phỏng camera, trước bước hợp nhất gợi ý loài. Chỉ số không phải độ chính xác sáu loài ngoài vườn. Một ảnh có 21 khung không phải “độ chính xác 21%”.

Nếu thầy hỏi ngưỡng 0,075 có phải chính xác 7,5%: “Không. Đó là ngưỡng lọc điểm phát hiện; precision/recall phải đo bằng đối chiếu nhãn trên một tập dữ liệu xác định.”

Nếu thầy hỏi có chẩn đoán bệnh cây không: “Hệ thống cung cấp điều kiện nhắc kiểm tra và gợi ý côn trùng. DHT11, mưa DO và ảnh bẫy chưa đủ để xác nhận tác nhân gây bệnh.”

## 10. Chỉ tay vào code theo câu hỏi

| Thầy hỏi | File cần mở | Hàm hoặc vị trí |
|---|---|---|
| Backend bắt đầu ở đâu | infra/cloudflare/src/worker.js | fetch dòng 501, handle dòng 292 |
| Nhận nhiệt độ ở đâu | infra/cloudflare/src/worker.js | receiveTelemetry dòng 185 |
| Kiểm tra payload ở đâu | infra/cloudflare/src/worker.js | parseTelemetry dòng 158 |
| Xác thực thiết bị ở đâu | infra/cloudflare/src/worker.js | authenticateDevice dòng 102 |
| Lưu và chống trùng bằng gì | worker.js và schema.sql | INSERT ON CONFLICT, khóa message_id |
| Bảng dữ liệu chính ở đâu | infra/cloudflare/schema.sql | telemetry, images |
| Đọc dữ liệu cho web ở đâu | infra/cloudflare/src/dashboard-data.js | dashboardData dòng 49, historyData dòng 115 |
| Đăng nhập và phân quyền | dashboard-auth.js và worker.js | loginDashboard dòng 186, requireDashboardSession dòng 208, guard dòng 411 |
| Chụp từ xa | camera-requests.js | createCameraRequest dòng 31, nextCameraRequest dòng 82 |
| Biết ảnh chụp xong bằng gì | camera-requests.sql | trigger dòng 20 |
| Bật tắt LED | led-control.js | setLed dòng 16, confirmLed dòng 36 |
| Cảnh báo kéo dài | observation-alerts.js | evaluateConditions dòng 72, evaluatePlantHealth dòng 105 |
| Từng loài có ngưỡng riêng | plant-health.js | pestHealthAlertInsert dòng 5 |
| AI trên cloud | automation.js | inferInCloud dòng 70, runAutomaticAnalysis dòng 138 |
| Lưu AI cùng cảnh báo | automation.js | persistAnalysisResult dòng 103 |
| AI phục hồi bằng trình duyệt | photo-analysis.js | claim dòng 26, complete dòng 44 |
| Gửi Telegram cho nhiều người | telegram-recipients.js | enqueueDeliveries dòng 132, flushDeliveries dòng 190 |
| Chu kỳ và binding | infra/cloudflare/wrangler.jsonc | main, DB, ASSETS, BROWSER, crons |
| Cấu hình model hiện tại | infra/cloudflare/ai/model.json | version, tên ONNX, ngưỡng và generic_test |
| Nối từ firmware đến backend | firmware/ptit_cloud_camera/cloud_transport.h | send dòng 130, sendTelemetry dòng 165, sendImage dòng 181 |
| Chu kỳ phần cứng | firmware/ptit_cloud_camera/ptit_cloud_camera.ino | hằng số dòng 11–24, loop dòng 481 |
| Web gọi API ở đâu | infra/cloudflare/dashboard/app.js | api dòng 32, refresh dòng 997, setInterval dòng 1251 |
| Chuẩn bị ảnh cho model | infra/cloudflare/dashboard/ai-inference.js | models, imageFor, inputFor, message handler |
| Gộp khung và gợi ý loài | infra/cloudflare/ai/insect-core.js | nms dòng 15, decode dòng 40, fuse dòng 63 |

Số dòng là bản đối chiếu ngày 09/11/2026; khi file thay đổi hãy tìm bằng tên hàm. Các file trong app/main.py và database thuộc một luồng triển khai khác, không dùng để giải thích backend web chính thức đang báo cáo.

## 11. Cách phản hồi khi chưa thuộc câu trả lời

Dùng cấu trúc: kết luận ngắn, giải thích luồng, mở hàm làm bằng chứng, nêu giới hạn nếu có.

Ví dụ: “Dạ có chống lưu trùng. Mỗi mẫu giữ một UUID, D1 đặt nó làm khóa chính. Em xin mở receiveTelemetry để chỉ câu INSERT ON CONFLICT. Cơ chế này chống trùng trong DB, chưa phải bảo đảm không mất mẫu khi mất điện.”

Nếu không nhớ tên hàm: “Dạ luồng xử lý là như vậy; em xin tìm theo từ khóa trong module để chỉ đúng đoạn code.” Dùng Ctrl+F tên hàm hoặc API, không tìm toàn dự án bằng một từ quá chung.

Nếu chưa biết thông số: “Dạ phần thông số đó em chưa đo trực tiếp nên chưa khẳng định. Với bản hiện tại em xác nhận được ...; để kết luận ... cần thử nghiệm ...”. Ví dụ chưa benchmark 100 trạm thì nói cần đo tải, không tự nêu khả năng đáp ứng.

Nếu bị hỏi ngoài vai trò: “Dạ phần em trực tiếp phụ trách là backend. Về luồng tích hợp, em hiểu ...; chi tiết quá trình huấn luyện/đo phần cứng em xin phối hợp thành viên phụ trách để trả lời chính xác.” Sau đó vẫn giải thích phần mình biết; không dùng phân công để né toàn bộ câu hỏi.

## 12. Kế hoạch ôn 120 phút

1. Phút 0–15: đọc mục 1–3. Tự kể lại luồng một mẫu nhiệt độ, không nhìn tài liệu.
2. Phút 15–40: mở worker.js và schema.sql. Tự giải thích authenticateDevice, parseTelemetry và receiveTelemetry.
3. Phút 40–60: học camera, LED và quyền truy cập bằng hai thao tác trên web.
4. Phút 60–80: học cảnh báo, AI và Telegram. Phân biệt queue, retry, lease và dedup.
5. Phút 80–100: tự trả lời các câu mục 7–8. Câu nào chưa nói được thì mở đúng hàm trong mục 10.
6. Phút 100–110: ôn sơ bộ firmware, frontend và AI ở mục 9.
7. Phút 110–120: nói thử phần backend trong hai phút rồi tập mở các file đã đánh dấu.

Trước buổi báo cáo: mở sẵn worker.js, schema.sql, dashboard-auth.js, camera-requests.js, observation-alerts.js và automation.js. Chuẩn bị ảnh và số liệu đã lưu nếu mạng không ổn định. Không thay đổi model/ngưỡng hoặc phát hành vội trước buổi báo cáo nếu chưa kiểm tra.

Khi demo, gửi tin thử chỉ tới người nhận đã thống nhất; nhãn tin thử phải rõ. Quan sát số đo, thời điểm, trạng thái lệnh và kết quả lưu. Nếu gặp lỗi, trình bày cách phân loại lỗi thay vì bấm lặp nhiều lần.

## 13. Tự kiểm tra trước khi ngủ

- Nói được trong một phút backend làm gì và chạy ở đâu.
- Kể được một mẫu đo từ ESP32 đến biểu đồ.
- Giải thích được UUID, hai timestamp và INSERT ON CONFLICT.
- Phân biệt xác thực và phân quyền.
- Giải thích được vì sao bấm chụp trả 202 và phải chờ.
- Phân biệt lệnh LED đã lưu với thiết bị đã xác nhận.
- Biết AI chạy ở đâu và backend lưu kết quả như thế nào.
- Phân biệt nhận diện côn trùng với chẩn đoán bệnh cây.
- Mở được các file ưu tiên mà không tìm mò toàn dự án.

Nguồn bổ sung chính thức: D1 SQL tại https://developers.cloudflare.com/d1/best-practices/query-d1/ và Cron Triggers tại https://developers.cloudflare.com/workers/configuration/cron-triggers/. Các con số, tuyến API, cách lưu ảnh và ngưỡng trong tài liệu này lấy từ mã dự án, không suy từ tài liệu dịch vụ.
