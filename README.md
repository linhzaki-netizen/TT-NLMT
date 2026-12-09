# Tính toán NLMT (Android v1.0)

Ứng dụng di động hỗ trợ tính toán cấu hình hệ thống điện năng lượng mặt trời (Hòa lưới bám tải & Hybrid có lưu trữ) trực tiếp từ hóa đơn tiền điện khách hàng.

## Tính năng chính
- **Biểu giá điện mới nhất (01/11/2026 - QĐ 2892/QĐ-BCT & QĐ 963/QĐ-BCT):**
  - Nhà dân dụng: Tự động giải ngược tiền điện theo **5 bậc thang** sinh hoạt.
  - Doanh nghiệp (Kinh doanh & Sản xuất/Nông nghiệp): Công tơ **3 khung giờ** (Cao điểm 17:30–22:30, Thấp điểm 00:00–06:00) cho cả Hạ áp và Trung áp.
- **Tách riêng Điện 1 Pha (220V) và Điện 3 Pha (380V)** với cảnh báo kỹ thuật phù hợp.
- **Tùy chỉnh thời gian sử dụng trong ngày** (4 mẫu 1 chạm + 3 thanh trượt Khung nắng / Khung tối / Khung đêm).
- **So sánh 3 phương án đầu tư**, biểu đồ hoàn vốn 10 năm, lưu lịch sử khách hàng và **xuất ảnh phiếu tư vấn PNG** gửi trực tiếp qua Zalo.
- Hoạt động **100% offline** trên điện thoại Android.

## Cách tự động biên dịch file `.apk` bằng GitHub Actions
1. Tạo kho lưu trữ (Repository) mới trên GitHub (để chế độ **Public** để dùng miễn phí không giới hạn phút build).
2. Giải nén file `.zip` và đưa toàn bộ thư mục/file bên trong lên nhánh `main` của kho lưu trữ (lưu ý đảm bảo có đủ thư mục `.github/workflows/build-apk.yml`).
3. Vào tab **Actions** trên GitHub → chờ tiến trình `Build Android APK (Tính toán NLMT)` chạy xong (khoảng 3–5 phút).
4. Bấm vào tiến trình vừa hoàn thành → kéo xuống mục **Artifacts** → tải **`Tinh-Toan-NLMT-Android-APK`** về điện thoại Android, giải nén và cài đặt file `.apk`.
