# DeepSeek RemNote — Vercel Bridge 0.2.2 (bản thử)

Extension nhỏ cho Chrome/Edge, không cần Node.js, RemNote desktop hoặc tiến trình localhost. Mục đích là giữ nguyên bản plugin đầy đủ: chuyển các yêu cầu tải tài nguyên của plugin DeepSeek từ CDN RemNote sang bản đã host trên Vercel, và tự động neo nút `floating_explain_btn` gọn vào bên trong thanh bar bôi đen ngay kế bên quyển sách 📖.

**Trạng thái:** bản 0.2.2 bổ sung `dock-explain-button.js` (chỉ chạy trên `remnote.com`, chỉ chỉnh vị trí hiển thị không đụng vào cây DOM React và không đọc dữ liệu ghi chú/API key) để đặt icon `32×32` của `floating_explain_btn` ngay cạnh `[data-cy="SelectedTextMenuButton: Explain"]` trong `[data-cy="selected-text-menu"]`.

## Cài bản thử

1. Giải nén `DeepSeekRemNoteBridge-v0.2.2.zip` ra một thư mục cố định. Nếu đã cài bản cũ, thay toàn bộ file trong thư mục cũ bằng các file mới (gồm cả `dock-explain-button.js`) rồi bấm **Reload** trên trang extension. Kiểm tra Version là **0.2.2** và quyền `http://localhost/*` xuất hiện.
2. Mở `chrome://extensions` (Edge: `edge://extensions`). Bật **Developer mode**, chọn **Load unpacked**, rồi chọn thư mục có `manifest.json`.
3. Trước tiên mở `http://localhost:8080/manifest.json`. Bản 0.2.1 phải chuyển hướng sang HTTPS Vercel và hiện JSON. Nếu vẫn connection refused, kiểm tra Version, quyền localhost và Errors của extension; chưa cần thao tác cài plugin.
4. Tải lại RemNote web, vào **Settings → Plugins → Build → Develop from localhost**, nhập `http://localhost:8080/` và bấm **Develop**. Nếu plugin DeepSeek đã cài, bật lại plugin đó. Không cần chạy server hoặc mở Run JS.
5. Tìm lệnh **Explain with DeepSeek** hoặc tab **DeepSeek Tutor**. Cần thấy giao diện và đọc/ghi Rem hoạt động mới xác nhận được bản thử.

Để kiểm tra mà không gửi ghi chú ra ngoài, mở sidebar trước và thử với nội dung mẫu. Chỉ nhập API key khi đã xác nhận đúng giao diện plugin; việc gọi DeepSeek vẫn do nút của plugin thực hiện.

## Extension làm gì?

- Chuyển yêu cầu GET/HEAD/OPTIONS cho hai ID `deepseek_explain_tutor` và `deepseek_explain_tutor_online`, phiên bản **1.0.0**, từ `remnoteplugins.com` sang `https://remnote-deepseek-tutor.vercel.app/`.
- Chuyển manifest và các tên file widget DeepSeek đã biết ở `http://localhost:8080/` sang hosting đó khi RemNote tải chúng. Cho phép riêng việc mở manifest ở tab mới để kiểm tra; không chuyển mọi trang localhost hoặc mọi cổng.
- Giữ đường dẫn file và query string, gồm `widgetName`, `pluginId` và ngữ cảnh widget. Áp dụng cho yêu cầu xuất phát từ RemNote, CDN plugin và hosting DeepSeek.
- Có một script bố cục nhỏ `dock-explain-button.js` chỉ chạy trên `remnote.com` để chừa khoảng trống `36px` cạnh nút quyển sách 📖 trong `[data-cy="selected-text-menu"]` và đặt khung `floating_explain_btn` (`32×32`) vào đúng ô đó. Không có background script, không đọc cookie, lịch sử duyệt web, nội dung ghi chú hay API key. Chrome hiển thị quyền host rộng theo tên miền, bao gồm `http://localhost/*`; rule thực tế giới hạn cổng **8080**, tên file plugin và hai ID CDN ở trên. Khi dùng server plugin thật ở cổng 8080, hãy tắt extension để tránh bị chuyển hướng sang Vercel.
- Không đổi thiết lập mixed content, CSP, quyền Native hay quyền SDK của RemNote.
- Tắt extension để ngừng chuyển hướng. Extension không ghi dữ liệu hoặc chỉnh trạng thái cài plugin.

## Giới hạn

Đây là thử nghiệm cá nhân dùng **Load unpacked**, chưa phát hành Chrome Web Store. Mỗi trình duyệt/máy cần nạp extension một lần và giữ thư mục đó. Máy bị quản trị chặn extension ngoài store có thể không cài được.

Redirect có thể tải được file nhưng kết nối SDK vẫn thất bại vì origin, kiểm tra cài đặt hoặc cơ chế khác của RemNote. Extension không tự cấp các quyền đó. Cần kiểm thử thực tế; nếu thất bại thì không tiếp tục nới bảo mật trình duyệt.

Vercel cung cấp bản runtime mới sau khi deploy và tải lại RemNote. Nếu tăng phiên bản manifest khỏi `1.0.0`, cần cập nhật `rules.json` và Reload extension. Hai ID plugin dùng vùng cài đặt riêng.

Nếu muốn phát hành store, phải thiết kế lại/đánh giá cách đóng gói mã và tuân thủ chính sách remote hosted code của Manifest V3; không mặc định bản redirect này được duyệt.

## Tài liệu

- Chrome redirect rules: https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
- Chrome remote hosted code: https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code
- RemNote development workflow: https://plugins.remnote.com/getting-started/quick_start_guide
