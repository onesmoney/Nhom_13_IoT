# Cache ESP32 bằng LittleFS và lọc mẫu DHT11 lúc khởi động

Firmware ghi từng mẫu vào LittleFS trước khi gửi Firebase. Khi Wi-Fi, Internet, xác thực hoặc request lỗi, mẫu vẫn ở hàng đợi; worker thử lại với backoff 1–30 giây. Mỗi request gửi một mẫu để giữ payload nhỏ, dùng `PATCH` với ID cố định. Sau HTTP 2xx đầy đủ, firmware mới ghi checkpoint ACK. Timeout hoặc reset trước checkpoint có thể gửi lại cùng ID mà không tạo thêm hàng mới.

## Dung lượng và X phút

Cấu hình tại `include/OfflineCacheConfig.h`:

- `OFFLINE_CACHE_MINUTES = 30`: mục tiêu 30 phút dữ liệu chưa ACK.
- `OFFLINE_CACHE_MAX_BYTES = 256 * 1024`: trần ngân sách bản ghi.
- `OFFLINE_CACHE_FS_RESERVE = 64 * 1024`: chừa vùng trống cho filesystem.

Chu kỳ lấy mẫu theo cấu hình của thiết bị, mặc định 5 giây. Một bản ghi nhị phân v1 có đúng 64 byte. Các segment chứa tối đa 32 bản ghi, được tái sử dụng tiếp sau reboot nếu đuôi hoàn chỉnh.

Khi khởi động, firmware tính số slot theo mục tiêu 30 phút ở chu kỳ ngắn nhất 1 giây, trần cache và dung lượng filesystem còn trống. Khi có đủ dung lượng, 1800 mẫu cần 115.200 byte trước khi tính block và metadata. Thay đổi chu kỳ lúc đang chạy giữ nguyên số slot và hàng đợi. Log `[CACHE]` hiển thị `capacity`, `recovered`, `X_seconds` theo chu kỳ lúc khởi động và số slot đã bị loại. Số slot giới hạn sức chứa của hàng đợi. Dữ liệu cũ sau mất điện vẫn được gửi khi thiết bị hoạt động lại.

Khi đầy, loại mẫu cũ nhất và lưu bộ đếm loại cùng checkpoint. Khi có lỗi ghi storage, log `sample_not_persisted=1`; không coi mẫu đó đã được bảo vệ. Mẫu đang gửi có thể vẫn đến cloud sau khi bị loại khỏi queue, nên bộ đếm phản ánh số mẫu bị loại khỏi bộ nhớ cục bộ, không khẳng định số hàng thiếu trên cloud.

## Mount và phục hồi

Phân vùng dữ liệu hiện tại mang nhãn `spiffs`; firmware mount nó bằng LittleFS. Tên nhãn không đồng nghĩa định dạng SPIFFS. `board_build.filesystem = littlefs` khai báo công cụ filesystem trong PlatformIO; không thay partition table hay tự nạp filesystem image.

Nếu mount thất bại, chỉ format lần đầu khi đọc và xác nhận **toàn bộ phân vùng là 0xFF**. Phân vùng đã có dữ liệu nhưng lỗi mount được giữ nguyên và báo lỗi; worker upload không khởi động. Không chạy lệnh erase flash hoặc upload filesystem image nếu cần giữ queue đang có trên thiết bị.

Journal nằm trong `/offline-v1/`. Hai checkpoint luân phiên có generation và CRC32. ACK chỉ có hiệu lực sau khi đóng tệp để LittleFS ghi dữ liệu xuống flash, rồi mở lại để đối chiếu nội dung. Bản ghi cũng có CRC32. Khi gặp bản ghi hỏng/ghi dở, firmware ghi nhận loại mẫu đó và tiếp tục các mẫu còn đọc được. Chỉ thu hồi segment sau checkpoint; ACK của một ticket đã bị producer loại không được xóa nhầm mẫu kế tiếp. File format v1 dùng layout little endian ESP32 đã khóa bằng `static_assert`; đổi layout cần migration hoặc namespace phiên bản mới. [API LittleFS](https://github.com/littlefs-project/littlefs/blob/master/lfs.h)

Sampling vẫn được phục vụ trong callback provisioning khi `setup()` đang chờ Wi-Fi, cũng như trong `loop()`. Ghi LittleFS có thể chiếm thời gian xử lý; việc thử nghiệm thời gian đọc cảm biến thực tế vẫn cần làm trên bo.

## Đồng hồ và Firebase

Thời gian được ghi lúc lấy mẫu. ID dài 20 ký tự có prefix thời gian đo tương thích Firebase push ID; suffix ngẫu nhiên được persist trước lần gửi đầu. Giá trị `timestamp` trên wire tiếp tục dùng epoch giây.

Nếu chưa sync NTP, giữ uptime và boot ID. Sau sync trong cùng phiên boot, suy ra thời gian mẫu trước đó rồi ghi bền khóa/thời gian đã hoàn thiện trước khi gửi. Nếu đã mất nguồn trước lần sync đầu, không có đủ thông tin để biết giờ đo: vẫn gửi mẫu với `timestamp=0`, `timeQuality="unknown"` và khóa nhận đã persist. Web bỏ những mẫu này khỏi biểu đồ thay vì gán nhầm chúng vào thời gian nhận.

Các mẫu gửi trễ hơn 10 giây hoặc phục hồi từ boot cũ được ghi nguyên tử cùng thông báo tại `/sensorData/_backfills/<device>`. Thông báo có revision là ID mẫu và khoảng thời gian cần đọc lại. Backend debounce thông báo, đọc lại dữ liệu nằm sau lưng cursor, xóa các cache lịch sử bị ảnh hưởng và phát trạng thái đã tải lại để giao diện cập nhật. Khi backend khởi động lại, lần nhận registry đầu cũng đối chiếu lại cache trên ổ đĩa. Mẫu chèn muộn vào bucket đã tổng hợp được giữ dưới dạng raw theo chính sách summary bất biến hiện tại.

Registry dùng cùng quyền đọc/ghi nhánh `sensorData`. Nếu Firebase có `.validate` riêng bắt buộc mọi child phải là một mẫu cảm biến, cần cho phép child metadata `_backfills`; firmware sẽ giữ mẫu và báo lỗi nếu server từ chối. Không thay rules của Firebase đang chạy trong lần triển khai mã này.

## DHT11

Mỗi lần `DhtSensor.begin()` sẽ reset trạng thái và bỏ **hai khung có checksum hợp lệ đầu tiên**. Khung lỗi không tính vào hai khung này. Cả nhiệt độ và độ ẩm từ hai khung đều không được đưa lên OLED, last-good fallback hoặc payload cảm biến hợp lệ. Từ khung hợp lệ thứ ba, hoạt động bình thường; hai lần đọc lỗi liên tiếp đầu vẫn được dùng mẫu tốt gần nhất, lần lỗi thứ ba ngừng dùng mẫu fallback như trước.

## Kiểm tra

Từ thư mục gốc dự án:

```powershell
./tests/run-host.ps1
node --test web/server/test/backfill.test.js
pio run
```

Host tests cần Visual Studio C++ Build Tools. Chúng biên dịch **mã OfflineQueue.cpp và DhtSensor.cpp thực tế** với adapter filesystem/GPIO trong RAM: kiểm tra FIFO, overflow, reboot, ghi dở, ACK dở, CRC, khóa persist, 10.000 bước thêm/ACK/reset và reset sau mỗi mẫu. Kiểm tra DHT mô phỏng xung 40 bit/checksum, bao gồm mẫu 0,6°C, lỗi xen giữa hai mẫu bỏ qua và việc reset bộ đếm sau `begin()`.

Node tests kiểm tra đọc bù mẫu trước warm cursor, deduplicate marker và vô hiệu hóa cache lịch sử trên ổ đĩa kể cả khi lần ghi cũ đang chạy. Đây là kiểm thử logic cục bộ; không thay cho thử mất nguồn thật hoặc thử HTTPS/Firebase trên bo.

Nghiệm thu trên thiết bị: tắt AP và tắt Internet riêng, giữ offline 1/15/30 phút, reset khi có backlog, cắt nguồn lúc ghi, kết nối lại rồi đối chiếu số mẫu/ID/thời gian. Theo dõi `cache_queued`, `cache_dropped`, heap và hoạt động OLED. Lần thay đổi này không tự nạp firmware vào bo hoặc sửa dữ liệu Firebase đang chạy.
