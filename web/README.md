# Dashboard giám sát môi trường – Nhóm 13

Dashboard hiển thị nhiệt độ, độ ẩm, ánh sáng và bụi mịn do ESP32 gửi lên Firebase Realtime Database. Người dùng có thể chọn thiết bị, xem dữ liệu gần đây hoặc tra cứu theo ngày.

Dữ liệu đi qua các thành phần sau:

```text
ESP32 → Firebase → Server Node.js/Express → Giao diện React
```

Server đọc dữ liệu từ Firebase, tính thống kê và gửi kết quả cho giao diện qua HTTP. Kết nối SSE chuyển các cập nhật mới đến trình duyệt.

## Cài đặt và chạy

Cần Node.js từ phiên bản 22 và một dự án Firebase có Realtime Database.

Từ thư mục gốc dự án:

```powershell
cd web
npm install
Copy-Item server/.env.example server/.env
```

Bước sao chép cấu hình chỉ cần thực hiện khi chưa có `server/.env`. Điền `FIREBASE_API_KEY` và `FIREBASE_DATABASE_URL` của dự án vào file này. Cơ chế đăng nhập hiện tại dùng Firebase Anonymous Authentication, nên cần bật phương thức đó trong Firebase Console.

Server tự gộp dữ liệu cũ thành các khoảng 5 phút và xóa mẫu gốc sau khi lưu kết quả. Vì vậy, cần sao lưu dữ liệu và kiểm tra quyền đọc/ghi trước lần chạy đầu.

Chạy khi phát triển:

```sh
npm run dev
```

Giao diện mở tại [localhost:5173](http://localhost:5173), server dùng cổng 4000.

Để chạy bản đã build:

```sh
npm run build
npm start
```

Khi đó mở [localhost:4000](http://localhost:4000). Server phục vụ cả API và giao diện.

## Cấu hình thiết bị

Trong **Cấu hình**, nhập **Tên thiết bị** rồi chọn **Lưu cấu hình** với phạm vi **Thiết bị đang chỉnh**. Tên hiển thị trong hộp chọn **Thiết bị**. Để trống tên để hiển thị địa chỉ MAC. Khi cập nhật dashboard đã triển khai, ghép mục `displayNames` trong [mẫu Rules](firebase-device-settings.rules.example.json) vào nhánh `rules.deviceSettings` hiện tại.

Mở hộp thoại **Cấu hình** trên dashboard và chọn **Thiết bị đang chỉnh** để tải các giá trị của thiết bị đó. Có thể đặt chu kỳ gửi dữ liệu từ 1 đến 3600 giây, chu kỳ kiểm tra cấu hình từ 5 đến 300 giây, màu cố định hoặc tự chuyển màu và ngưỡng bật đèn từ 0 đến 65535 lux. Giá trị mặc định lần lượt là 5 giây, 30 giây, tự chuyển màu và 100 lux. Đèn RGB bật khi BH1750 có số đo mới thấp hơn ngưỡng. Ngưỡng 0 lux tắt đèn.

Trong **Vai trò của ESP32**, chọn **Đọc cảm biến** hoặc **Điều khiển quạt**. Bo quạt gửi tốc độ RPM và web ẩn dữ liệu môi trường, chu kỳ gửi dữ liệu và cài đặt đèn. Vai trò và cấu hình quạt lưu riêng theo MAC. Với **Một thiết bị khác** hoặc **Tất cả thiết bị**, web có thể sao chép chu kỳ kiểm tra cấu hình sang mọi thiết bị đã đăng ký, kể cả khi offline. Chu kỳ gửi dữ liệu và cài đặt đèn chỉ có thể sao chép giữa các thiết bị đọc cảm biến.

Trong **Chế độ tốc độ quạt**, **Chỉnh tay** đặt PWM từ 0 đến 100%. **Tự động theo PM2.5** bật quạt theo ngưỡng đã chọn (mặc định 35 µg/m³) và tăng PWM từ 30 đến 100% khi bụi tăng. Quạt tắt ở ngưỡng thấp hơn ngưỡng bật để tránh bật tắt liên tục khi số đo dao động. Chọn thời gian chạy thử từ 1 đến 60 phút (mặc định 10 phút). Cuối mỗi lần thử, firmware so sánh PM2.5 đã làm mượt với lúc bắt đầu. Nếu bụi giảm ít hơn 10% hoặc 3 µg/m³, tùy mức nào lớn hơn, quạt nghỉ 30 phút. Quạt sẽ thử lại nếu hết thời gian nghỉ mà bụi vẫn ở mức cần bật. OLED hiển thị số phút nghỉ còn lại.

Chọn PMS7003 gắn trên bo quạt hoặc một ESP32 đọc cảm biến đặt cùng phòng. Với nguồn là bo khác, đặt chu kỳ gửi của bo đó từ 30 giây trở xuống. Bo quạt đọc Firebase khoảng 10 giây một lần. Khi `sensorData` có `.indexOn` cho `deviceName`, bo lấy bản ghi mới nhất của nguồn. Khi thiếu chỉ mục, bo đọc tối đa 48 bản ghi trong khoảng thời gian gần nhất theo khóa và chọn bản ghi của nguồn đã cấu hình. Firebase Rules cần cho phép truy vấn tương ứng. Serial báo lỗi lần đầu, nhắc khoảng mỗi phút nếu lỗi kéo dài và báo khi đọc lại được PM2.5. [Tài liệu truy vấn Firebase REST](https://firebase.google.com/docs/database/rest/retrieve-data)

Trong chế độ tự động, nếu quạt đang chạy khi mẫu PM2.5 hết hạn, firmware giảm dần PWM từ mức hiện tại xuống 5% rồi đặt 0% sau 30 phút thiếu dữ liệu. OLED hiển thị số phút còn lại. Thẻ **Trạng thái quạt** trên dashboard báo mất dữ liệu từ cảm biến bụi, giờ dự kiến tắt theo giờ Việt Nam và thời gian còn lại do ESP32 gửi. Khi có mẫu hợp lệ trở lại, quạt dùng mẫu mới để tiếp tục điều tốc tự động.

Khi quạt nghỉ, thẻ **Trạng thái quạt** hiển thị giờ dự kiến chạy lại và thời gian còn lại. Hết giờ nghỉ, quạt chạy lại nếu PM2.5 vẫn đạt ngưỡng. Nếu chưa có mẫu, quạt chạy dự phòng 1 phút ở mức đích 30% PWM. Khi quạt đang dừng và chờ PM2.5, ESP32 đặt lịch chạy dự phòng sau 30 phút. Nếu dữ liệu vẫn thiếu sau mỗi lượt chạy dự phòng, ESP32 lên lịch lượt tiếp theo sau 30 phút. Khi nhận được mẫu hợp lệ, quạt quay về điều khiển theo PM2.5.

Dùng **Chạy ngay** khi quạt đang nghỉ hoặc đang dừng chờ PM2.5. Bấm một lần để mở hộp thoại, chọn mức đích từ 5 đến 100% PWM và thời gian từ 1 đến 60 phút rồi bấm **Bắt đầu chạy**. Trình duyệt nhớ thông số của từng quạt sau khi máy chủ nhận lệnh. Bấm đúp để chạy theo thông số đã lưu. Nếu chưa lưu, bấm đúp vẫn mở hộp thoại. Thẻ trạng thái hiển thị giờ quạt quay về chế độ tự động. Quạt dùng kiểu khởi động đã lưu và giữ mức đích trong lượt chạy hẹn giờ, kể cả khi thiếu mẫu. ESP32 kiểm tra lệnh khoảng mỗi 2 giây và bỏ qua lệnh cũ hơn 15 giây.

Trong khi **Đang chạy hẹn giờ**, bấm **Chỉnh tốc độ** để đổi PWM mục tiêu của lượt đó. Giờ quay về chế độ tự động vẫn giữ nguyên. Khi đã nạp firmware hỗ trợ, thẻ trạng thái hiển thị riêng PWM mục tiêu, PWM ESP32 đang điều khiển và RPM đo qua Tach. Các Firebase Rules hiện có cần cho phép các trường `timedRunId`, `timedEndsAt` và `targetPwmPercent` trong trạng thái thiết bị và dạng cập nhật `fanRunNow` trong mẫu Rules.

Bấm **Hủy hẹn giờ** để kết thúc lượt hiện tại và quay về điều khiển theo PM2.5 ngay khi ESP32 nhận lệnh.

Khi lưu **Chỉnh tay**, máy chủ xóa lệnh hẹn giờ còn chờ trong cùng lần cập nhật cấu hình. ESP32 hủy lượt hẹn giờ đang chạy ngay sau khi nhận cấu hình và dùng mức PWM đã lưu cho chế độ Chỉnh tay.

Trong **Cấu hình → Kiểu khởi động quạt**, **Từ từ** bắt đầu ở tối đa 20% PWM và tăng dần đến mức đích trong 8 giây. **Gấp** chuyển ngay đến mức PWM đích. Mặc định là **Từ từ**. Trên bản triển khai hiện có, ghép các mục `fanRunNow` và `config/fanStartMode` từ mẫu [Firebase Rules](firebase-device-settings.rules.example.json) vào nhánh thiết bị trước khi gửi lệnh hoặc lưu tùy chọn.

Serial in dòng `[STATUS]` mỗi phút với giờ địa phương, trạng thái Wi-Fi và trạng thái xác thực Firebase. Trên bo quạt, dòng này hiển thị PWM, RPM, PM2.5 và số phút giây còn lại để đánh giá lần chạy thử hoặc thử lại sau khi nghỉ. Trong lúc chạy thử, PWM được tính theo mẫu PM2.5 mới. Bo xét mẫu khoảng mỗi 5 giây với PMS7003 gắn trực tiếp hoặc khoảng 10 giây khi đọc từ Firebase.

ESP32 ghi trạng thái mới nhất tại `/deviceStatus/<MAC>` trong Firebase Realtime Database mỗi phút và khi đổi pha hoặc đổi PWM. Web nhận trạng thái của bo quạt đang chọn qua SSE và hiển thị đồng hồ đếm ngược ngay phía trên biểu đồ **Tốc độ quạt**. Sau 150 giây chưa có bản cập nhật, web đánh dấu mất cập nhật. Nếu Firebase từ chối quyền đọc hoặc ghi nhánh mới, ghép `rules.deviceStatus` từ [mẫu Firebase Rules](firebase-device-settings.rules.example.json) vào Rules của dự án và thay `REPLACE_WITH_SERVER_UID` bằng UID của tài khoản server. Mẫu Rules cho phép bo ESP32 đã đăng ký ghi trạng thái và tài khoản server đọc trạng thái để truyền về web.

1. Bật Email/Password trong Firebase Authentication và tạo tài khoản riêng cho server. Điền `FIREBASE_SERVER_EMAIL` và `FIREBASE_SERVER_PASSWORD` vào `server/.env`. Giữ Anonymous Authentication cho ESP32.
2. Thay `REPLACE_WITH_SERVER_UID` bằng UID của tài khoản server rồi ghép nhánh `rules.deviceSettings` từ [mẫu Rules](firebase-device-settings.rules.example.json) vào Realtime Database Rules hiện tại. Cấp cho tài khoản server quyền cần thiết trên các nhánh dữ liệu và gộp mẫu mà server đang dùng. Đặt quyền ghi theo từng nhánh vì quyền ghi ở nhánh gốc được kế thừa. [Tài liệu Firebase Rules](https://firebase.google.com/docs/database/security/core-syntax)
3. Khởi động lại web và nạp cùng firmware mới lên mỗi bo ESP32. Sau khi có Wi-Fi và đăng nhập Firebase, firmware gửi GET đến `/deviceSettings/<MAC>.json`, đăng ký MAC nếu cần, rồi kiểm tra lại theo chu kỳ đang dùng. Cấu hình cũ mặc định là vai trò cảm biến, PWM 0% và chu kỳ kiểm tra 30 giây nếu chưa có trường đó. Sau 15 giây chờ phản hồi lúc khởi động, bo cảm biến có thể lấy mẫu theo cấu hình lưu trong NVS hoặc theo mặc định. Bo quạt giữ PWM 0% cho đến lần đọc cấu hình hợp lệ đầu tiên sau khi khởi động. Nếu mạng gián đoạn sau khi đã nhận cấu hình, bo tiếp tục dùng cấu hình gần nhất.

### Đấu quạt ARCTIC P14 Pro Black

Cấp nguồn DC 12 V cho quạt (dòng danh định 0,35 A) và nối chung GND nguồn với GND ESP32. Quạt điều tốc bằng tín hiệu PWM open-drain 25 kHz ở chân 4. Dưới 5% PWM, quạt dừng. [Thông số quạt](https://www.arctic.de/media/ac/2f/6a/1753621498/Spec_Sheet_P14_Pro_EN.pdf) · [Hướng dẫn PWM](https://support.arctic.de/p14-pro/)

| Chân trên giắc quạt | Đấu nối |
| --- | --- |
| 1 · GND | GND nguồn 12 V, GND ESP32 và Source của AO3400A |
| 2 · +12 V | Cực dương nguồn 12 V |
| 3 · Tach | GPIO34 với điện trở 4,7 kΩ kéo lên 3V3 |
| 4 · PWM | Drain của AO3400A |

Nối GPIO33 qua điện trở 100 Ω với Gate của AO3400A. Thêm điện trở kéo Gate lên chân 3V3 của ESP32 (10 kΩ) để giữ PWM ở mức thấp khi GPIO đang ở trở kháng cao. Firmware đảo duty để 0% kéo chân PWM xuống GND và 100% nhả chân PWM. Khi ESP32 mất nguồn riêng nhưng quạt vẫn có 12 V, chân PWM có thể được nhả và quạt có thể chạy tối đa. [Datasheet AO3400A](https://www.aosmd.com/res/datasheets/AO3400A.pdf)

Với ngõ Tach open-drain của quạt PWM 4 dây, kéo đường Tach lên 3V3 bằng điện trở 4,7 kΩ và xác nhận mức cao khoảng 3,3 V trước khi nối GPIO34. Bo ở vai trò quạt tính RPM theo 2 xung mỗi vòng, chỉ chấp nhận mức cao hoặc thấp đã kéo dài ít nhất 200 µs. OLED cập nhật RPM khoảng 2 giây một lần. Sau mỗi lần đổi PWM, firmware bắt đầu một khoảng đếm mới. [Đặc tả Tach của Intel](https://www.intel.co.jp/content/dam/www/public/us/en/documents/design-guides/celeron-400-guide.pdf) · [GPIO ESP32](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-reference/peripherals/gpio.html)

Module IRF520 cũ nên tháo khỏi đường điều khiển quạt này. IRF520 có điện trở dẫn được công bố tại điện áp Gate 10 V, còn GPIO ESP32 dùng 3,3 V. Chân PWM của quạt có thể tự kéo lên đến 5,25 V, nên đưa chân này vào Drain của transistor như bảng trên. Firmware giữ GPIO13 ở LOW và điều khiển quạt bằng PWM từ GPIO33. [Datasheet IRF520](https://www.vishay.com/docs/91017/irf520.pdf) · [Mức điện áp chân PWM](https://support.arctic.de/p14-pro/)

Ở lệnh 50%, tín hiệu tại GPIO33 có tần số xấp xỉ 25 kHz và tỷ lệ mức HIGH xấp xỉ 50%. Ở lệnh 0% và 100%, firmware dùng GPIO giữ mức cố định HIGH và LOW tương ứng. Nếu Tach vẫn đo được RPM sau 15 giây nghỉ, Serial báo một lần. Khi đó đo chân 4 của quạt so với GND quạt trong lúc OLED hiện `PWM:0%`. Đầu vào PWM của P14 Pro cần ở mức LOW không quá 0,8 V. [Hướng dẫn PWM của ARCTIC](https://support.arctic.de/p14-pro/)

Mẫu đo trực tiếp có thêm `pushIntervalSeconds` để dashboard tính khoảng chờ giữa các bản ghi. Nếu Firebase Rules kiểm tra danh sách trường của mẫu đo, cho phép trường số nguyên này từ 1 đến 3600.

Ở chế độ quạt, ESP32 gửi RPM đo qua chân Tach lên `/sensorData/<pushId>/fanRpm` mỗi 5 giây khi có số đo hợp lệ. Mẫu RPM cũng được lưu để gửi bù khi mất mạng. Dashboard hiện biểu đồ **Tốc độ quạt** nếu khoảng thời gian đã chọn có mẫu RPM. Nếu Firebase Rules đang kiểm tra cấu trúc mẫu, cho phép `fanRpm` là số không âm ở `sensorData` và `sensorData5m`. Mẫu quạt từ ESP32 có `fanRpm` thay cho `sensors`, còn mẫu gộp có thể chứa cả hai khi ESP32 đổi vai trò trong cùng khoảng 5 phút. Nếu rules của nhánh gộp liệt kê các chỉ số, thêm `aggregation/metrics/fanRpm`.

Để cấu hình qua tên miền, đặt `DEVICE_SETTINGS_PASSWORD` trong `web/server/.env` trên máy chủ rồi khởi động lại ứng dụng. Khi mở **Cấu hình** lần đầu trên HTTPS, nhập mật khẩu quản trị. Sau khi xác thực, trình duyệt ghi nhớ mật khẩu trong `localStorage` của tên miền. Khi đổi mật khẩu trên máy chủ, trình duyệt sẽ yêu cầu nhập mật khẩu mới. Có thể xóa dữ liệu trang trong trình duyệt để bỏ mật khẩu đã lưu.

Proxy HTTPS cần kết nối tới backend qua loopback và ghi đè `X-Forwarded-Proto` bằng `$scheme`, `X-Real-IP` bằng địa chỉ client do proxy xác định. Trên localhost, dashboard có thể ghi cấu hình trực tiếp. Proxy có xác thực riêng vẫn có thể gắn header `X-Device-Settings-Token` khớp với `DEVICE_SETTINGS_PROXY_TOKEN` của server. Đặt các giá trị này ở máy chủ và giữ cổng backend trong mạng nội bộ.

## Sử dụng

Chọn thiết bị, mở bộ lọc thời gian rồi bấm **Áp dụng**. Có bốn khoảng gần đây: 15 phút, 1 giờ, 6 giờ và 24 giờ. Phần lịch cho phép chọn khoảng ngày hoặc từng ngày, tối đa 31 ngày trong một yêu cầu.

Ngày được tính theo giờ Việt Nam (UTC+7). Có thể chọn từ ngày đầu tiên có dữ liệu của thiết bị đến hôm nay; ngày không có số đo sẽ hiển thị thông báo trống. Trạng thái thiết bị vẫn dựa trên dữ liệu mới nhất khi đang xem lịch sử.

Các biểu đồ và thống kê nhỏ nhất, trung bình, lớn nhất dùng cùng khoảng đã chọn. Giá trị cảm biến bị lỗi được bỏ qua, không thay bằng số 0. Biểu đồ ngắt nét ở khoảng thiếu dữ liệu; dữ liệu lịch sử đã gộp được biểu diễn bằng trung vị 5 phút.

## Cấu hình server

Các biến nằm trong `server/.env`:

| Biến | Ý nghĩa |
| --- | --- |
| `FIREBASE_API_KEY` | API key của dự án Firebase |
| `FIREBASE_DATABASE_URL` | Địa chỉ Realtime Database |
| `FIREBASE_DATA_PATH` | Nhánh dữ liệu gốc, mặc định `sensorData` |
| `PORT` | Cổng server, mặc định 4000 |
| `HISTORY_HOURS` | Số giờ dữ liệu gần đây giữ trong bộ nhớ. File mẫu đặt 24; nếu không khai báo thì dùng 168 |
| `CACHE_FILE` | Đường dẫn lưu cache, tính từ `server/`; mặc định `.cache/sensor-cache.json`. Đặt `off` để chỉ dùng RAM |
| `COMPACTION_RETAIN_DAYS` | Thời gian giữ mẫu gốc trước khi gộp, mặc định 1 ngày |
| `DEBUG_API_TOKEN` | Mã truy cập riêng cho API đếm bản ghi |

Nhánh tổng hợp là `sensorData5m`. Server cần đọc được cả nhánh này và nhánh dữ liệu gốc. Các thông số về chu kỳ, số dòng và dung lượng mỗi lượt gộp có trong `server/.env.example`.

## Lưu và tải dữ liệu

Dữ liệu gần đây được giữ trong RAM để trình duyệt không phải truy vấn Firebase mỗi lần cập nhật. Cache trên ổ đĩa giúp server khôi phục dữ liệu sau khi khởi động lại; file đang dùng có hậu tố `.mixed-v2.json`. Khi kết nối lại, server đọc phần dữ liệu còn thiếu và đối chiếu các bản tổng hợp.

Lịch sử của một ngày đã kết thúc được lưu riêng theo ngày và thiết bị trong thư mục `<CACHE_FILE>.history-v1/`. Cache này có hạn 72 giờ kể từ lúc tải xong. Xem lại hoặc bấm tải lại trong thời hạn đó vẫn dùng cache; các chỉnh sửa trực tiếp trên Firebase chỉ xuất hiện sau khi cache hết hạn và được tải lại. Ngoại lệ: thông báo gửi bù của ESP32 tại `sensorData/_backfills` sẽ vô hiệu hóa cache lịch sử và đọc lại phần dữ liệu cũ, kể cả sau khi server khởi động lại. Ngày hôm nay được đọc từ Firebase.

Khi mất kết nối, phần dữ liệu đã lưu vẫn có thể xem được và được đánh dấu chưa đồng bộ. Nếu triển khai trên máy chủ có ổ đĩa tạm, cần gắn vùng lưu trữ lâu dài để giữ cache qua các lần triển khai. Mỗi bộ cache chỉ dùng cho một tiến trình ghi.

Một số giới hạn cần biết:

- Danh sách thiết bị lấy từ dữ liệu gần đây; thiết bị đã ngừng gửi lâu có thể không xuất hiện.
- Ngày đầu tiên có dữ liệu được lưu trong RAM 24 giờ. Khởi động lại server sẽ tìm lại mốc này.
- Truy vấn lịch sử có giới hạn số dòng và dung lượng. Nếu khoảng chọn quá lớn, cần chia thành các khoảng nhỏ hơn.
- Firmware LittleFS tạo khóa theo thời gian đo và thông báo khi gửi bù để server đọc lại dữ liệu trước cursor. Bản ghi cũ không theo cơ chế này hoặc có đồng hồ sai vẫn có thể nằm ngoài khoảng tìm kiếm. Khi `timestamp = 0`, server dùng thời gian trong khóa, trừ mẫu có `timeQuality="unknown"` sẽ được bỏ khỏi biểu đồ.
- Việc sửa hoặc xóa dữ liệu cũ trực tiếp trên Firebase có thể không được cache phát hiện ngay.

## Các API chính

| API | Nội dung |
| --- | --- |
| `GET /api/status` | Kết nối Firebase, tiến độ đồng bộ, cache và tác vụ gộp |
| `GET /api/devices` | Danh sách thiết bị và thời điểm gửi gần nhất |
| `GET /api/device-settings/devices` | Vai trò và tên hiển thị, kể cả với thiết bị đã đăng ký chưa có dữ liệu đo |
| `GET /api/device-settings?device=<MAC>` | Cấu hình của MAC được chọn và danh sách thiết bị có thể cấu hình |
| `PUT /api/device-settings/<MAC>` | Lưu `{scope, targetDevice, settings}`. Phạm vi `current`, `device` hoặc `all`. Chỉ phạm vi `device` cần `targetDevice`. Có thể lưu `settingsCheckIntervalSeconds` riêng hoặc gửi cả nhóm `pushIntervalSeconds`, `rgbColor`, `lightThresholdLux`. Màu là `#rrggbb` hoặc `rainbow`. Nếu ứng dụng cũ bỏ qua `settingsCheckIntervalSeconds`, server giữ chu kỳ kiểm tra đã lưu của từng thiết bị. Phản hồi gồm `appliedDevices`. |
| `GET /api/readings` | Dữ liệu biểu đồ và thống kê cảm biến. Dùng `kind=fan` để lấy tốc độ quạt. |
| `GET /api/availability` | Khoảng ngày có thể chọn cho thiết bị |
| `GET /api/stream` | Luồng cập nhật SSE. Dùng `deviceStatus=<MAC>` để nhận thêm trạng thái mới nhất của thiết bị. |
| `GET /api/debug/counts` | Số khóa con trực tiếp tại các nhánh dữ liệu |

Ví dụ truy vấn số đo:

```text
/api/readings?range=1h
/api/readings?dates=2026-11-01,2026-11-02
/api/readings?date=2026-11-01&mode=day
```

Thêm `device=<MAC>` để lọc theo thiết bị. API cũng hỗ trợ `mode=week` với tham số `date`, tính tuần từ thứ Hai đến Chủ nhật. Mỗi yêu cầu chỉ dùng một cách chọn thời gian.

Các API dữ liệu hiện chưa có cơ chế đăng nhập người dùng. Riêng `/api/debug/counts` chỉ cho phép kết nối từ máy đang chạy server khi chưa đặt token; nếu đặt `DEBUG_API_TOKEN`, mọi yêu cầu phải có header `Authorization: Bearer <token>`. Khi đưa server qua proxy công khai, cần đặt token hoặc chặn API này tại proxy.

## Kiểm tra khi gặp lỗi

Mở [API trạng thái](http://localhost:4000/api/status) và xem log terminal. `readiness.ready` cho biết dữ liệu đã sẵn sàng; trạng thái kết nối online chưa có nghĩa là đã tải xong dữ liệu.

Nếu không tải được số đo, kiểm tra cấu hình Firebase, Anonymous Authentication và quyền đọc hai nhánh. Nếu có lỗi gộp, xem phần `compaction` trong trạng thái và quyền ghi/xóa của server. Quyền xóa dữ liệu cần giới hạn cho danh tính server; đăng nhập ẩn danh hiện tại không tự phân biệt server với các tài khoản ẩn danh khác.
