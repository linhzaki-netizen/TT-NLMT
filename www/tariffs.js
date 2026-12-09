/**
 * Biểu giá bán lẻ điện Việt Nam áp dụng từ 01/11/2026
 * Nguồn: Quyết định 2892/QĐ-BCT (giá bán điện) & Quyết định 963/QĐ-BCT (khung giờ 3 giá)
 * Tất cả đơn giá dưới đây là giá CHƯA VAT (VNĐ/kWh).
 */
window.SOLAR_DEFAULTS = {
  brand: {
    companyName: "TÍNH TOÁN NLMT",
    consultantName: "Kỹ sư tư vấn NLMT",
    hotline: "09xx.xxx.xxx"
  },
  vatRate: 8, // % VAT hiện hành
  panelWatt: 580, // Công suất 1 tấm pin (W)
  panelArea: 2.58, // Diện tích 1 tấm pin (m²)
  roofFactor: 1.15, // Hệ số khoảng trống lối đi / mép mái
  batteryDoD: 0.85, // Độ xả sâu hiệu dụng pin LiFePO4
  batteryEff: 0.92, // Hiệu suất chu trình sạc-xả pin
  systemDegradation: 0.005, // Suy hao tấm pin mỗi năm (0.5%)
  tariffEscalation: 0.03, // Mức tăng giá điện dự kiến mỗi năm (3%)

  // Đơn giá đầu tư tham khảo (VNĐ) - người dùng tự chỉnh trong Cài đặt
  pricing: {
    ongrid1P: 11500000,   // VNĐ/kWp Hòa lưới 1 pha
    ongrid3P: 10500000,   // VNĐ/kWp Hòa lưới 3 pha
    hybrid1P: 13500000,   // VNĐ/kWp Hybrid 1 pha (chưa tính pin lưu trữ)
    hybrid3P: 13000000,   // VNĐ/kWp Hybrid 3 pha (chưa tính pin lưu trữ)
    batteryPerKwh: 4600000 // VNĐ/kWh Pin lưu trữ LiFePO4
  },

  // Sản lượng thực tế trung bình theo vùng (kWh/kWp/ngày - đã bao gồm tổn hao hệ thống PR ~80%)
  regions: [
    { id: "north", name: "Miền Bắc", yieldPerDay: 3.5 },
    { id: "north_central", name: "Bắc Trung Bộ (Thanh Hóa – Hà Tĩnh)", yieldPerDay: 3.9 },
    { id: "central", name: "Trung Bộ (Quảng Bình – Khánh Hòa)", yieldPerDay: 4.1 },
    { id: "highlands", name: "Tây Nguyên", yieldPerDay: 4.3 },
    { id: "south", name: "Miền Nam & Đông Nam Bộ", yieldPerDay: 4.4 }
  ],

  // 4 mẫu thói quen sử dụng điện theo 3 khung giờ khớp biểu giá mới
  // day: 06:00-17:30 | eve: 17:30-22:30 (Cao điểm) | night: 22:30-06:00 (Chủ yếu Thấp điểm)
  usagePresets: [
    { id: "away_day", label: "Đi làm cả ngày", desc: "Tối dùng nhiều", day: 25, eve: 55, night: 20 },
    { id: "home_office", label: "Ở nhà / Văn phòng", desc: "Ngày nhiều", day: 65, eve: 25, night: 10 },
    { id: "factory_day", label: "Xưởng ban ngày", desc: "Hành chính", day: 80, eve: 15, night: 5 },
    { id: "continuous_24h", label: "Chạy đều 24/24", desc: "Trang trại / Kho", day: 48, eve: 21, night: 31 }
  ],

  // Biểu giá sinh hoạt 5 bậc (chưa VAT - QĐ 2892/QĐ-BCT)
  residentialTiers: [
    { name: "Bậc 1 (0–100 kWh)", limit: 100, price: 1901 },
    { name: "Bậc 2 (101–200 kWh)", limit: 100, price: 2289 },
    { name: "Bậc 3 (201–400 kWh)", limit: 200, price: 2894 },
    { name: "Bậc 4 (401–700 kWh)", limit: 300, price: 3456 },
    { name: "Bậc 5 (> 700 kWh)", limit: Infinity, price: 3844 }
  ],

  // Biểu giá doanh nghiệp 3 khung giờ (chưa VAT - QĐ 2892/QĐ-BCT)
  touTariffs: {
    business_lv: {
      label: "Kinh doanh – Hạ áp (≤ 1kV)",
      normal: 3089,
      offpeak: 1880,
      peak: 5313
    },
    business_mv: {
      label: "Kinh doanh – Trung áp (> 1kV)",
      normal: 2829,
      offpeak: 1577,
      peak: 4924
    },
    production_lv: {
      label: "Sản xuất / Nông nghiệp – Hạ áp (≤ 1kV)",
      normal: 1966,
      offpeak: 1274,
      peak: 3586
    },
    production_mv: {
      label: "Sản xuất – Trung áp (> 1kV – 35kV)",
      normal: 1814,
      offpeak: 1166,
      peak: 3348
    }
  }
};
