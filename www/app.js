(function () {
  "use strict";

  const STORAGE_SETTINGS = "nlmt_settings_v1";
  const STORAGE_HISTORY = "nlmt_history_v1";

  let settings = loadSettings();
  let state = {
    inputMode: "vnd",        // "vnd" | "kwh"
    customerType: "business", // "residential" | "business" | "production"
    voltage: "lv",            // "lv" | "mv"
    phase: 3,                 // 1 | 3
    pctDay: 48,
    pctEve: 21,
    pctNight: 31,
    selectedPkgIdx: 2,
    lastResult: null
  };

  // --- Helpers ---
  const $ = (id) => document.getElementById(id);
  const fmtInt = (n) => Math.round(n).toLocaleString("vi-VN");
  const fmtDec = (n, d = 1) => Number(n).toLocaleString("vi-VN", { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtTrieu = (vnd) => {
    if (vnd >= 1e9) return fmtDec(vnd / 1e9, 2) + " tỷ";
    if (vnd >= 1e6) return fmtDec(vnd / 1e6, 1) + " tr";
    return fmtInt(vnd) + " đ";
  };

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(() => t.classList.remove("show"), 2400);
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadSettings() {
    const base = deepClone(window.SOLAR_DEFAULTS);
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_SETTINGS) || "null");
      if (saved) {
        if (saved.brand) Object.assign(base.brand, saved.brand);
        if (saved.pricing) Object.assign(base.pricing, saved.pricing);
        if (saved.vatRate !== undefined) base.vatRate = Number(saved.vatRate);
        if (saved.panelWatt !== undefined) base.panelWatt = Number(saved.panelWatt);
      }
    } catch (e) {}
    return base;
  }

  function parseNumericInput(str) {
    const digits = String(str || "").replace(/[^\d]/g, "");
    return digits ? parseInt(digits, 10) : 0;
  }

  // --- Electricity Bill Math (Vietnam EVN 01/11/2026) ---
  function calcResidentialBill(kwh, vatMult) {
    let rem = Math.max(0, kwh);
    let preVat = 0;
    const breakdown = [];
    for (const tier of settings.residentialTiers) {
      if (rem <= 0) break;
      const take = Math.min(rem, tier.limit);
      preVat += take * tier.price;
      breakdown.push({ name: tier.name, kwh: take, price: tier.price * vatMult });
      rem -= take;
    }
    return { preVat, total: preVat * vatMult, breakdown };
  }

  function solveResidentialKwhFromBill(billInclVat, vatMult) {
    let remPreVat = Math.max(0, billInclVat / vatMult);
    let totalKwh = 0;
    for (const tier of settings.residentialTiers) {
      if (remPreVat <= 0) break;
      if (tier.limit === Infinity) {
        totalKwh += remPreVat / tier.price;
        remPreVat = 0;
      } else {
        const maxTierCost = tier.limit * tier.price;
        if (remPreVat >= maxTierCost) {
          totalKwh += tier.limit;
          remPreVat -= maxTierCost;
        } else {
          totalKwh += remPreVat / tier.price;
          remPreVat = 0;
        }
      }
    }
    return totalKwh;
  }

  // Map 3 user time windows onto EVN weekly TOU buckets (QĐ 963/QĐ-BCT):
  // - 06:00-17:30 (all 7 days) -> 100% Normal
  // - 17:30-22:30 (T2-T7 = 6/7 Peak, CN = 1/7 Normal)
  // - 22:30-06:00 (22:30-24:00 = 1.5/7.5 = 20% Normal; 00:00-06:00 = 6/7.5 = 80% Off-peak)
  function getTouShares(pDay, pEve, pNight) {
    const normal = pDay + (pEve / 7) + (pNight * 0.2);
    const peak = pEve * (6 / 7);
    const offpeak = pNight * 0.8;
    return { normal, peak, offpeak };
  }

  function getActiveTouTariff(customerType, voltage) {
    const key = `${customerType}_${voltage}`;
    return settings.touTariffs[key] || settings.touTariffs.business_lv;
  }

  // Snap inverter sizes to standard market ratings (kW)
  function pickInverterKw(kwp, phase, isHybrid) {
    const list1P = isHybrid ? [3, 5, 6, 8, 10] : [3, 5, 6, 8, 10];
    const list3P = isHybrid
      ? [5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100]
      : [5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 110, 125];
    const list = phase === 1 ? list1P : list3P;
    // Allow up to ~1.25x DC/AC oversizing
    const minAc = kwp / 1.25;
    for (const kw of list) {
      if (kw >= minAc) return kw;
    }
    return Math.ceil(minAc / 10) * 10;
  }

  function snapBatteryKwh(neededNominal, phase) {
    if (neededNominal <= 0) return 0;
    // Standard LiFePO4 modules: 5.12 kWh increments (or 10/15/20/25/30/40/50...)
    if (neededNominal <= 6) return 5;
    if (neededNominal <= 12) return 10;
    if (neededNominal <= 17) return 15;
    if (neededNominal <= 22) return 20;
    if (neededNominal <= 27) return 25;
    if (neededNominal <= 33) return 30;
    return Math.ceil(neededNominal / 5) * 5;
  }

  // --- Core Solar System Calculation Engine ---
  function calculateSolar(input) {
    const vatMult = 1 + (settings.vatRate / 100);
    const pDay = input.pctDay / 100;
    const pEve = input.pctEve / 100;
    const pNight = input.pctNight / 100;
    const isRes = input.customerType === "residential";
    const panelKw = settings.panelWatt / 1000;
    const monthlyYieldPerKwp = input.yieldPerDay * 30;

    let monthlyKwh = 0;
    let monthlyBill = 0;
    let avgPriceInclVat = 0;
    let touInfo = null;

    if (isRes) {
      if (input.inputMode === "vnd") {
        monthlyBill = input.rawValue;
        monthlyKwh = solveResidentialKwhFromBill(monthlyBill, vatMult);
      } else {
        monthlyKwh = input.rawValue;
        monthlyBill = calcResidentialBill(monthlyKwh, vatMult).total;
      }
      avgPriceInclVat = monthlyKwh > 0 ? monthlyBill / monthlyKwh : 0;
    } else {
      const tariff = getActiveTouTariff(input.customerType, input.voltage);
      const shares = getTouShares(pDay, pEve, pNight);
      const weightedPreVat =
        shares.normal * tariff.normal +
        shares.peak * tariff.peak +
        shares.offpeak * tariff.offpeak;
      avgPriceInclVat = weightedPreVat * vatMult;

      if (input.inputMode === "vnd") {
        monthlyBill = input.rawValue;
        monthlyKwh = avgPriceInclVat > 0 ? monthlyBill / avgPriceInclVat : 0;
      } else {
        monthlyKwh = input.rawValue;
        monthlyBill = monthlyKwh * avgPriceInclVat;
      }
      touInfo = {
        tariff,
        shares,
        pNormalIncl: tariff.normal * vatMult,
        pPeakIncl: tariff.peak * vatMult,
        pOffpeakIncl: tariff.offpeak * vatMult,
        kwhNormal: monthlyKwh * shares.normal,
        kwhPeak: monthlyKwh * shares.peak,
        kwhOffpeak: monthlyKwh * shares.offpeak
      };
    }

    const dailyKwh = monthlyKwh / 30;
    const dailyDayKwh = dailyKwh * pDay;
    const dailyEveKwh = dailyKwh * pEve;
    const dailyNightKwh = dailyKwh * pNight;

    const avgDayLoadKw = dailyDayKwh / 11.5; // 06:00 - 17:30
    const avgEveLoadKw = dailyEveKwh / 5.0;  // 17:30 - 22:30

    // Helper to evaluate a specific package config
    function buildPackage(id, shortName, fullName, isHybrid, targetSolarKwhPerDay, targetBatteryNomKwh) {
      const minKwp = input.phase === 1 ? 3.0 : 5.0;
      const rawKwp = Math.max(minKwp, targetSolarKwhPerDay / input.yieldPerDay);
      let panelCount = Math.max(4, Math.round(rawKwp / panelKw));
      // Keep 3-phase minimum realistic string count (~9 panels = ~5.2 kWp)
      if (input.phase === 3 && panelCount < 9) panelCount = 9;
      const kwp = Number((panelCount * panelKw).toFixed(2));
      const areaM2 = Math.round(panelCount * settings.panelArea * settings.roofFactor);
      const invKw = pickInverterKw(kwp, input.phase, isHybrid);
      const batteryKwh = isHybrid ? snapBatteryKwh(targetBatteryNomKwh, input.phase) : 0;
      const usableBatDaily = batteryKwh * settings.batteryDoD;

      const grossSolarDaily = kwp * input.yieldPerDay;
      const grossSolarMonthly = grossSolarDaily * 30;

      // Energy flow simulation (daily average, zero-export self-consumption)
      // 1. Direct solar used during 06:00-17:30 (limited by load coincidence ~88% for ongrid, ~96% with hybrid buffer)
      const dayCoincidence = isHybrid ? 0.96 : 0.86;
      const directDayUsed = Math.min(grossSolarDaily, dailyDayKwh * dayCoincidence);
      const surplusAfterDay = Math.max(0, grossSolarDaily - directDayUsed);

      // 2. Surplus stored in battery (with round-trip efficiency)
      let dischargedEve = 0;
      let dischargedNight = 0;
      let storedToBat = 0;

      if (isHybrid && usableBatDaily > 0) {
        const maxChargeNeed = usableBatDaily / settings.batteryEff;
        storedToBat = Math.min(surplusAfterDay, maxChargeNeed);
        let availableDischarge = storedToBat * settings.batteryEff;

        // Priority 1: Discharge during Evening / Peak (17:30 - 22:30)
        dischargedEve = Math.min(availableDischarge, dailyEveKwh);
        availableDischarge = Math.max(0, availableDischarge - dischargedEve);

        // Priority 2: Discharge during Night (22:30 - 06:00)
        // For Business/Production TOU: only discharge into 22:30-24:00 (20% of night = Normal rate),
        // avoid discharging into cheap Off-peak (00:00-06:00) where grid is cheaper than battery wear.
        const maxNightOffset = isRes ? dailyNightKwh * 0.92 : dailyNightKwh * 0.22;
        dischargedNight = Math.min(availableDischarge, maxNightOffset);
      }

      const usableDailyKwh = directDayUsed + dischargedEve + dischargedNight;
      const usableMonthlyKwh = usableDailyKwh * 30;

      // Financial Savings Calculation
      let monthlySavings = 0;
      let newMonthlyBill = 0;

      if (isRes) {
        const remKwh = Math.max(0, monthlyKwh - usableMonthlyKwh);
        newMonthlyBill = calcResidentialBill(remKwh, vatMult).total;
        monthlySavings = Math.max(0, monthlyBill - newMonthlyBill);
      } else {
        // Compute exact TOU reduction
        const savedNormalKwh =
          (directDayUsed + dischargedEve * (1 / 7) + dischargedNight) * 30;
        const savedPeakKwh = dischargedEve * (6 / 7) * 30;

        // Also account for battery arbitrage on rainy days? Keep conservative: solar-only offset
        monthlySavings =
          savedNormalKwh * touInfo.pNormalIncl +
          savedPeakKwh * touInfo.pPeakIncl;
        monthlySavings = Math.min(monthlyBill * 0.96, monthlySavings);
        newMonthlyBill = Math.max(0, monthlyBill - monthlySavings);
      }

      const savePct = monthlyBill > 0 ? (monthlySavings / monthlyBill) * 100 : 0;

      // CAPEX calculation
      let kwpRate = 0;
      if (isHybrid) {
        kwpRate = input.phase === 1 ? settings.pricing.hybrid1P : settings.pricing.hybrid3P;
      } else {
        kwpRate = input.phase === 1 ? settings.pricing.ongrid1P : settings.pricing.ongrid3P;
      }
      // Small scale discount for larger commercial systems (>20 kWp)
      let scaleFactor = 1.0;
      if (kwp >= 50) scaleFactor = 0.88;
      else if (kwp >= 25) scaleFactor = 0.93;

      const capex = Math.round((kwp * kwpRate * scaleFactor + batteryKwh * settings.pricing.batteryPerKwh) / 100000) * 100000;
      const annualSavingsY1 = monthlySavings * 12;
      const paybackYears = annualSavingsY1 > 0 ? capex / annualSavingsY1 : 0;

      // 10-year cumulative cashflow
      const cashflow10y = [];
      let cum = -capex;
      for (let yr = 1; yr <= 10; yr++) {
        const deg = Math.pow(1 - settings.systemDegradation, yr - 1);
        const esc = Math.pow(1 + settings.tariffEscalation, yr - 1);
        const yrSave = annualSavingsY1 * deg * esc;
        cum += yrSave;
        cashflow10y.push({ year: yr, yearly: yrSave, cumulative: cum });
      }

      // Backup hours at average load
      const avgTotalLoadKw = dailyKwh / 24;
      const backupHours = isHybrid && avgTotalLoadKw > 0 ? (usableBatDaily / avgTotalLoadKw) : 0;

      return {
        id,
        shortName,
        fullName,
        isHybrid,
        kwp,
        panelCount,
        areaM2,
        invKw,
        phase: input.phase,
        batteryKwh,
        usableBatDaily,
        grossSolarMonthly,
        usableMonthlyKwh,
        monthlySavings,
        newMonthlyBill,
        savePct,
        capex,
        paybackYears,
        backupHours,
        cashflow10y,
        recommended: false
      };
    }

    // --- Sizing the 3 Packages ---
    // Package 1: On-Grid Zero-Export (Vốn thấp - Phủ tải ban ngày)
    const targetOngridDaily = dailyDayKwh * 0.85;
    const pkg1 = buildPackage(
      "ongrid",
      "Hòa lưới",
      "Gói 1: Hòa lưới bám tải (Tiết kiệm vốn)",
      false,
      targetOngridDaily,
      0
    );

    // Package 2: Hybrid Standard (Cắt giờ cao điểm / Bậc cao)
    const targetBat2 = (dailyEveKwh * 0.95) / settings.batteryDoD;
    const targetSolar2 = dailyDayKwh * 0.72 + (dailyEveKwh * 0.95) / settings.batteryEff;
    const pkg2 = buildPackage(
      "hybrid_std",
      "Hybrid vừa",
      "Gói 2: Hybrid tiêu chuẩn (Cắt cao điểm)",
      true,
      targetSolar2,
      Math.max(5, targetBat2)
    );

    // Package 3: Hybrid Optimal (Tối ưu hóa đơn & Dự phòng mạnh)
    let targetBat3 = 0;
    let targetSolar3 = 0;
    if (isRes) {
      // Aim to reduce residual grid bill down to Tier 1-2 (~150 kWh/month = 5 kWh/day)
      const targetOffsetDaily = Math.max(dailyKwh * 0.75, dailyKwh - 5);
      const nightNeed = Math.max(0, targetOffsetDaily - dailyDayKwh * 0.95);
      targetBat3 = (nightNeed / settings.batteryDoD) * 1.08;
      targetSolar3 = dailyDayKwh * 0.95 + (nightNeed / settings.batteryEff);
    } else {
      // Business / Production: Cover ~90% daytime + 100% evening peak + 22:30-24:00 normal (~20% night), keep 00-06h off-peak on grid
      const batDischTarget = dailyEveKwh + dailyNightKwh * 0.2;
      targetBat3 = (batDischTarget / settings.batteryDoD) * 1.05;
      targetSolar3 = dailyDayKwh * 0.92 + (batDischTarget / settings.batteryEff);
    }
    const pkg3 = buildPackage(
      "hybrid_opt",
      "Hybrid tối ưu",
      "Gói 3: Hybrid tối ưu (Cắt mạnh & Dự phòng)",
      true,
      Math.max(targetSolar3, targetSolar2 * 1.25),
      Math.max(pkg2.batteryKwh + 5, targetBat3)
    );

    const packages = [pkg1, pkg2, pkg3];

    // Pick Smart Recommendation
    let recIdx = 2;
    if (pDay >= 0.72) {
      recIdx = 0; // Daytime factory/office -> On-grid fastest ROI
    } else if (monthlyBill < 3500000) {
      recIdx = 1; // Moderate bill -> Balanced Hybrid
    } else {
      recIdx = 2; // High bill or heavy peak/24h -> Optimal Hybrid
    }
    packages[recIdx].recommended = true;

    // Engineering Notes
    const notes = [];
    if (input.phase === 1 && (pkg2.kwp > 10 || pkg3.kwp > 10)) {
      notes.push({
        type: "warn",
        text: "⚠ Lưu ý điện 1 pha: Công suất tính toán vượt 10 kWp. Lưới 1 pha nên giới hạn biến tần ≤ 10 kW hoặc nâng cấp công tơ lên 3 pha 380V để cân bằng tải an toàn."
      });
    }
    if (input.phase === 3) {
      notes.push({
        type: "info",
        text: "⚡ Kỹ thuật 3 pha: Với hệ Hybrid 3 pha, nên chọn Inverter hỗ trợ xả lệch pha 100% (Unbalanced Output) để cấp tải 1 pha ổn định khi mất điện lưới."
      });
    }
    if (!isRes && monthlyKwh < 2000) {
      notes.push({
        type: "warn",
        text: "ℹ Sản lượng ước tính dưới 2.000 kWh/tháng: Kiểm tra thực tế hóa đơn khách hàng xem đang áp công tơ 3 giá hay 1 giá bình quân."
      });
    }
    if (!isRes && pNight >= 0.25) {
      notes.push({
        type: "info",
        text: "💡 Chiến lược lưu trữ: Khung giờ thấp điểm (00:00–06:00) giá điện lưới rất rẻ (" +
          fmtInt(touInfo.pOffpeakIncl) + " đ/kWh). App tự động ưu tiên dùng pin cắt giờ cao điểm (" +
          fmtInt(touInfo.pPeakIncl) + " đ/kWh) và giữ giờ thấp điểm dùng lưới để tối ưu hoàn vốn."
      });
    }
    if (isRes && monthlyKwh > 400) {
      notes.push({
        type: "info",
        text: "💡 Sinh hoạt bậc cao: Khách đang dùng " + fmtInt(monthlyKwh - 400) +
          " kWh/tháng ở Bậc 4–5 (giá " + fmtInt(3456 * vatMult) + "–" + fmtInt(3844 * vatMult) +
          " đ/kWh). Hệ NLMT sẽ triệt tiêu trực tiếp các bậc đắt nhất này."
      });
    }

    return {
      input,
      monthlyBill,
      monthlyKwh,
      avgPriceInclVat,
      dailyKwh,
      avgDayLoadKw,
      avgEveLoadKw,
      packages,
      recIdx,
      notes,
      timestamp: new Date().toISOString()
    };
  }

  // --- UI Rendering ---
  function initUI() {
    // Populate regions
    const sel = $("regionSelect");
    sel.innerHTML = "";
    settings.regions.forEach((r) => {
      const opt = document.createElement("option");
      opt.value = r.id;
      opt.textContent = `${r.name} (${r.yieldPerDay}h)`;
      if (r.id === "north_central") opt.selected = true;
      sel.appendChild(opt);
    });
    $("yieldInput").value = 3.9;

    // Populate usage presets
    const pWrap = $("usagePresetGroup");
    pWrap.innerHTML = "";
    settings.usagePresets.forEach((p) => {
      const div = document.createElement("div");
      div.className = "opt-card" + (p.id === "continuous_24h" ? " active" : "");
      div.dataset.preset = p.id;
      div.innerHTML = `<span class="opt-title">${p.label}</span><span class="opt-sub">${p.day}% / ${p.eve}% / ${p.night}%</span>`;
      div.addEventListener("click", () => {
        document.querySelectorAll("#usagePresetGroup .opt-card").forEach((c) => c.classList.remove("active"));
        div.classList.add("active");
        setSliders(p.day, p.eve, p.night);
      });
      pWrap.appendChild(div);
    });

    applyBrandHeader();
    populateSettingsForm();
    renderTariffReference();
    renderHistory();
    bindEvents();

    // Run initial calculation so Tab 2 is ready immediately
    runCalculation(false);
  }

  function applyBrandHeader() {
    $("headerAppName").textContent = settings.brand.companyName || "Tính toán NLMT";
  }

  function setSliders(day, eve, night) {
    state.pctDay = day;
    state.pctEve = eve;
    state.pctNight = night;
    $("sliderDay").value = day;
    $("sliderEve").value = eve;
    $("sliderNight").value = night;
    $("lblPctDay").textContent = day + "%";
    $("lblPctEve").textContent = eve + "%";
    $("lblPctNight").textContent = night + "%";
    $("barDay").style.width = day + "%";
    $("barEve").style.width = eve + "%";
    $("barNight").style.width = night + "%";
  }

  function handleSliderChange(changed) {
    // Keep 3 sliders always summing to 100%
    document.querySelectorAll("#usagePresetGroup .opt-card").forEach((c) => c.classList.remove("active"));
    let d = parseInt($("sliderDay").value, 10);
    let e = parseInt($("sliderEve").value, 10);
    let n = parseInt($("sliderNight").value, 10);

    if (changed === "day") {
      const rem = 100 - d;
      const sumEN = e + n;
      if (sumEN <= 0) { e = Math.round(rem / 2); n = rem - e; }
      else { e = Math.round((e / sumEN) * rem); n = rem - e; }
    } else if (changed === "eve") {
      const rem = 100 - e;
      const sumDN = d + n;
      if (sumDN <= 0) { d = Math.round(rem / 2); n = rem - d; }
      else { d = Math.round((d / sumDN) * rem); n = rem - d; }
    } else {
      const rem = 100 - n;
      const sumDE = d + e;
      if (sumDE <= 0) { d = Math.round(rem / 2); e = rem - d; }
      else { d = Math.round((d / sumDE) * rem); e = rem - d; }
    }
    setSliders(d, e, n);
  }

  function switchTab(tabId) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    $(tabId).classList.add("active");
    document.querySelector(`.nav-btn[data-tab="${tabId}"]`).classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function bindEvents() {
    // Bottom nav
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Input formatting
    $("consumptionInput").addEventListener("input", (e) => {
      const val = parseNumericInput(e.target.value);
      e.target.value = val ? val.toLocaleString("vi-VN") : "";
      document.querySelectorAll("#quickMoneyChips .chip").forEach((c) => {
        c.classList.toggle("active", parseInt(c.dataset.val, 10) === val);
      });
    });

    // Mode toggle (VNĐ / kWh)
    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".mode-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.inputMode = btn.dataset.mode;
        if (state.inputMode === "vnd") {
          $("consumptionLabel").textContent = "Tiền điện trung bình / tháng";
          $("consumptionUnit").textContent = "VNĐ/th";
          $("consumptionInput").value = "10.000.000";
          $("quickMoneyChips").classList.remove("hidden");
        } else {
          $("consumptionLabel").textContent = "Sản lượng điện tiêu thụ / tháng";
          $("consumptionUnit").textContent = "kWh/th";
          $("consumptionInput").value = "2.500";
          $("quickMoneyChips").classList.add("hidden");
        }
      });
    });

    // Quick chips
    document.querySelectorAll("#quickMoneyChips .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll("#quickMoneyChips .chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        $("consumptionInput").value = parseInt(chip.dataset.val, 10).toLocaleString("vi-VN");
      });
    });

    // Customer Type
    document.querySelectorAll("#customerTypeGroup .opt-card").forEach((card) => {
      card.addEventListener("click", () => {
        document.querySelectorAll("#customerTypeGroup .opt-card").forEach((c) => c.classList.remove("active"));
        card.classList.add("active");
        state.customerType = card.dataset.type;
        const isRes = state.customerType === "residential";
        $("voltageField").classList.toggle("hidden", isRes);
        // Smart default phase & preset suggestion
        if (isRes) {
          selectPhase(1);
          setSliders(25, 55, 20);
          highlightPreset("away_day");
        } else if (state.customerType === "production") {
          selectPhase(3);
          setSliders(80, 15, 5);
          highlightPreset("factory_day");
        } else {
          selectPhase(3);
          setSliders(48, 21, 31);
          highlightPreset("continuous_24h");
        }
      });
    });

    // Voltage
    document.querySelectorAll("#voltageGroup .opt-card").forEach((card) => {
      card.addEventListener("click", () => {
        document.querySelectorAll("#voltageGroup .opt-card").forEach((c) => c.classList.remove("active"));
        card.classList.add("active");
        state.voltage = card.dataset.voltage;
      });
    });

    // Phase
    document.querySelectorAll("#phaseGroup .opt-card").forEach((card) => {
      card.addEventListener("click", () => selectPhase(parseInt(card.dataset.phase, 10)));
    });

    // Region select
    $("regionSelect").addEventListener("change", (e) => {
      const reg = settings.regions.find((r) => r.id === e.target.value);
      if (reg) $("yieldInput").value = reg.yieldPerDay;
    });

    // Sliders
    $("sliderDay").addEventListener("input", () => handleSliderChange("day"));
    $("sliderEve").addEventListener("input", () => handleSliderChange("eve"));
    $("sliderNight").addEventListener("input", () => handleSliderChange("night"));

    // Calculate button
    $("btnCalculate").addEventListener("click", () => runCalculation(true));

    // Save History
    $("btnSaveHistory").addEventListener("click", saveCurrentToHistory);
    $("btnClearHistory").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_HISTORY);
      renderHistory();
      showToast("Đã xóa toàn bộ lịch sử");
    });

    // Export Image
    $("btnExportCard").addEventListener("click", generateQuoteCardImage);
    $("btnCloseModal").addEventListener("click", () => $("exportModal").classList.remove("open"));
    $("exportModal").addEventListener("click", (e) => {
      if (e.target === $("exportModal")) $("exportModal").classList.remove("open");
    });

    // Settings
    $("btnSaveSettings").addEventListener("click", saveSettingsFromForm);
    $("btnResetSettings").addEventListener("click", () => {
      localStorage.removeItem(STORAGE_SETTINGS);
      settings = loadSettings();
      populateSettingsForm();
      applyBrandHeader();
      renderTariffReference();
      runCalculation(false);
      showToast("Đã khôi phục cài đặt mặc định");
    });
  }

  function selectPhase(p) {
    state.phase = p;
    document.querySelectorAll("#phaseGroup .opt-card").forEach((c) => {
      c.classList.toggle("active", parseInt(c.dataset.phase, 10) === p);
    });
  }

  function highlightPreset(id) {
    document.querySelectorAll("#usagePresetGroup .opt-card").forEach((c) => {
      c.classList.toggle("active", c.dataset.preset === id);
    });
  }

  function runCalculation(goToResultTab) {
    const rawVal = parseNumericInput($("consumptionInput").value);
    if (!rawVal || rawVal <= 0) {
      showToast("Vui lòng nhập số tiền điện hoặc số kWh hợp lệ!");
      return;
    }

    const yieldVal = parseFloat($("yieldInput").value) || 3.9;
    const regionObj = settings.regions.find((r) => r.id === $("regionSelect").value) || settings.regions[1];

    const input = {
      customerName: ($("customerName").value || "").trim(),
      inputMode: state.inputMode,
      rawValue: rawVal,
      customerType: state.customerType,
      voltage: state.voltage,
      phase: state.phase,
      regionName: regionObj.name,
      yieldPerDay: Math.max(2.5, Math.min(5.5, yieldVal)),
      pctDay: state.pctDay,
      pctEve: state.pctEve,
      pctNight: state.pctNight
    };

    const res = calculateSolar(input);
    state.lastResult = res;
    state.selectedPkgIdx = res.recIdx;

    renderResults(res);
    if (goToResultTab) switchTab("tab-result");
  }

  function getTypeLabel(type, voltage) {
    if (type === "residential") return "Nhà dân dụng (5 bậc)";
    const vTxt = voltage === "mv" ? "Trung áp" : "Hạ áp";
    if (type === "business") return `DN Kinh doanh (${vTxt})`;
    return `DN Sản xuất (${vTxt})`;
  }

  function renderResults(res) {
    const typeLbl = getTypeLabel(res.input.customerType, res.input.voltage);
    $("resProfileTag").textContent = `${typeLbl} • Điện ${res.input.phase} Pha • ${res.input.yieldPerDay}h nắng`;
    $("resCustomerTitle").textContent = res.input.customerName || "Kết quả phân tích phụ tải";
    $("resAvgPrice").textContent = `~${fmtInt(res.avgPriceInclVat)} đ/kWh`;

    $("resBill").textContent = fmtTrieu(res.monthlyBill);
    $("resKwh").textContent = `${fmtInt(res.monthlyKwh)} kWh`;
    $("resBaseLoad").textContent = `${fmtDec(res.avgDayLoadKw)} / ${fmtDec(res.avgEveLoadKw)} kW`;

    // Engineering Notes
    const notesBox = $("engineeringNotes");
    notesBox.innerHTML = res.notes
      .map((n) => `<div class="note-box note-${n.type}">${n.text}</div>`)
      .join("");

    // Package Selector Tabs
    const tabsWrap = $("pkgTabs");
    tabsWrap.innerHTML = "";
    res.packages.forEach((pkg, idx) => {
      const div = document.createElement("div");
      div.className = "pkg-tab" + (idx === state.selectedPkgIdx ? " active" : "");
      div.innerHTML = `
        ${pkg.recommended ? '<span class="pkg-badge">KHUYÊN DÙNG</span>' : ""}
        <span class="pkg-name">${pkg.shortName}</span>
        <span class="pkg-kwp">${fmtDec(pkg.kwp)} kWp</span>
        <span class="pkg-bat">${pkg.batteryKwh > 0 ? "+ Pin " + pkg.batteryKwh + " kWh" : "Không lưu trữ"}</span>
      `;
      div.addEventListener("click", () => {
        state.selectedPkgIdx = idx;
        renderResults(res);
      });
      tabsWrap.appendChild(div);
    });

    // Selected Package Detail
    const selPkg = res.packages[state.selectedPkgIdx];
    $("pkgDetailTitle").textContent = selPkg.fullName;

    const specs = [
      ["Công suất hệ pin (DC)", `${fmtDec(selPkg.kwp, 2)} kWp (${selPkg.panelCount} tấm ${settings.panelWatt}Wp)`],
      ["Diện tích mái cần thiết", `~${selPkg.areaM2} m²`],
      ["Biến tần (Inverter)", `${selPkg.isHybrid ? "Hybrid" : "Hòa lưới bám tải"} ${selPkg.phase} pha – ${selPkg.invKw} kW`],
      ["Pin lưu trữ (LiFePO4)", selPkg.batteryKwh > 0 ? `${selPkg.batteryKwh} kWh (xả thực ~${fmtDec(selPkg.usableBatDaily, 1)} kWh/ng)` : "Không có (bám tải trực tiếp)"],
      ["Sản lượng phát / thực dùng", `${fmtInt(selPkg.grossSolarMonthly)} / ${fmtInt(selPkg.usableMonthlyKwh)} kWh/tháng`],
      ["Tiền điện tiết kiệm / tháng", `${fmtTrieu(selPkg.monthlySavings)} (-${fmtDec(selPkg.savePct, 0)}%)`, "highlight-green"],
      ["Tiền điện còn phải trả EVN", `${fmtTrieu(selPkg.newMonthlyBill)} / tháng`],
      ["Chi phí đầu tư dự kiến", `${fmtTrieu(selPkg.capex)}`, "highlight-orange"],
      ["Thời gian hoàn vốn dự kiến", `~${fmtDec(selPkg.paybackYears, 1)} năm`],
      ["Dự phòng khi mất điện lưới", selPkg.isHybrid ? `~${fmtDec(selPkg.backupHours, 1)} giờ ở tải trung bình` : "Ngắt khi mất điện lưới"]
    ];

    $("pkgSpecList").innerHTML = specs
      .map(([k, v, cls]) => `<li class="spec-row"><span class="spec-key">${k}</span><span class="spec-val ${cls || ""}">${v}</span></li>`)
      .join("");

    renderCashflowSVG(selPkg);
    renderComparisonTable(res.packages);
  }

  // Lightweight Offline SVG Cashflow Chart
  function renderCashflowSVG(pkg) {
    const data = pkg.cashflow10y;
    const W = 560, H = 210;
    const padL = 56, padR = 14, padT = 18, padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const minVal = Math.min(-pkg.capex, ...data.map((d) => d.cumulative));
    const maxVal = Math.max(pkg.capex * 0.2, ...data.map((d) => d.cumulative));
    const range = Math.max(1, maxVal - minVal);
    const yZero = padT + ((maxVal - 0) / range) * plotH;

    const barW = (plotW / data.length) * 0.62;
    let bars = "";
    data.forEach((d, i) => {
      const x = padL + (i + 0.5) * (plotW / data.length) - barW / 2;
      const yVal = padT + ((maxVal - d.cumulative) / range) * plotH;
      const top = Math.min(yZero, yVal);
      const h = Math.max(2, Math.abs(yVal - yZero));
      const fill = d.cumulative >= 0 ? "#10B981" : "#F59E0B";
      bars += `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${fill}" />`;
      bars += `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#64748B">N${d.year}</text>`;
    });

    const net10 = data[data.length - 1].cumulative;
    const svg = `
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
        <line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${W - padR}" y2="${yZero.toFixed(1)}" stroke="#0F172A" stroke-width="1.2" stroke-dasharray="4 3" />
        <text x="${padL - 6}" y="${(yZero + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="#0F172A" font-weight="700">0đ</text>
        <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-size="10" fill="#059669">+${fmtTrieu(maxVal)}</text>
        <text x="${padL - 6}" y="${padT + plotH}" text-anchor="end" font-size="10" fill="#D97706">-${fmtTrieu(Math.abs(minVal))}</text>
        ${bars}
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:12px;color:#475569;margin-top:6px;padding:0 4px">
        <span>🟠 Đang thu hồi vốn</span>
        <span>🟢 Lãi ròng sau 10 năm: <strong style="color:#059669">${net10 >= 0 ? "+" : ""}${fmtTrieu(net10)}</strong></span>
      </div>
    `;
    $("cashflowChart").innerHTML = svg;
  }

  function renderComparisonTable(pkgs) {
    $("compTable").innerHTML = `
      <thead>
        <tr>
          <th>Tiêu chí</th>
          <th>${pkgs[0].shortName}</th>
          <th>${pkgs[1].shortName}</th>
          <th>${pkgs[2].shortName}</th>
        </tr>
      </thead>
      <tbody>
        <tr><td>Công suất pin</td><td>${fmtDec(pkgs[0].kwp)} kWp</td><td>${fmtDec(pkgs[1].kwp)} kWp</td><td>${fmtDec(pkgs[2].kwp)} kWp</td></tr>
        <tr><td>Lưu trữ</td><td>—</td><td>${pkgs[1].batteryKwh} kWh</td><td>${pkgs[2].batteryKwh} kWh</td></tr>
        <tr><td>Tiết kiệm/th</td><td>${fmtTrieu(pkgs[0].monthlySavings)}</td><td>${fmtTrieu(pkgs[1].monthlySavings)}</td><td>${fmtTrieu(pkgs[2].monthlySavings)}</td></tr>
        <tr><td>Giảm hóa đơn</td><td>${fmtDec(pkgs[0].savePct, 0)}%</td><td>${fmtDec(pkgs[1].savePct, 0)}%</td><td>${fmtDec(pkgs[2].savePct, 0)}%</td></tr>
        <tr><td>Đầu tư</td><td>${fmtTrieu(pkgs[0].capex)}</td><td>${fmtTrieu(pkgs[1].capex)}</td><td>${fmtTrieu(pkgs[2].capex)}</td></tr>
        <tr><td>Hoàn vốn</td><td>${fmtDec(pkgs[0].paybackYears, 1)} năm</td><td>${fmtDec(pkgs[1].paybackYears, 1)} năm</td><td>${fmtDec(pkgs[2].paybackYears, 1)} năm</td></tr>
      </tbody>
    `;
  }

  // --- History Management ---
  function saveCurrentToHistory() {
    if (!state.lastResult) return;
    const list = JSON.parse(localStorage.getItem(STORAGE_HISTORY) || "[]");
    const pkg = state.lastResult.packages[state.selectedPkgIdx];
    list.unshift({
      id: Date.now(),
      dateStr: new Date().toLocaleString("vi-VN"),
      input: state.lastResult.input,
      monthlyBill: state.lastResult.monthlyBill,
      monthlyKwh: state.lastResult.monthlyKwh,
      chosenPkg: `${pkg.shortName} ${fmtDec(pkg.kwp)} kWp${pkg.batteryKwh ? " + " + pkg.batteryKwh + " kWh" : ""}`,
      capex: pkg.capex
    });
    localStorage.setItem(STORAGE_HISTORY, JSON.stringify(list.slice(0, 30)));
    renderHistory();
    showToast("Đã lưu phương án vào Lịch sử!");
  }

  function renderHistory() {
    const list = JSON.parse(localStorage.getItem(STORAGE_HISTORY) || "[]");
    const box = $("historyList");
    if (!list.length) {
      box.innerHTML = `<div style="text-align:center;color:#94A3B8;padding:24px 0;font-size:13.5px">Chưa có phương án nào được lưu.</div>`;
      return;
    }
    box.innerHTML = "";
    list.forEach((item) => {
      const row = document.createElement("div");
      row.className = "history-item";
      row.innerHTML = `
        <div class="history-info">
          <div class="history-title">${item.input.customerName || "Khách hàng chưa đặt tên"} • ${fmtTrieu(item.monthlyBill)}/th</div>
          <div class="history-meta">${getTypeLabel(item.input.customerType, item.input.voltage)} • ${item.input.phase} Pha • <strong>${item.chosenPkg}</strong></div>
          <div class="history-meta">${item.dateStr} • Vốn ~${fmtTrieu(item.capex)}</div>
        </div>
        <button type="button" class="btn-danger">Xóa</button>
      `;
      row.querySelector(".history-info").addEventListener("click", () => {
        loadHistoryItem(item.input);
      });
      row.querySelector(".btn-danger").addEventListener("click", () => {
        const next = list.filter((x) => x.id !== item.id);
        localStorage.setItem(STORAGE_HISTORY, JSON.stringify(next));
        renderHistory();
      });
      box.appendChild(row);
    });
  }

  function loadHistoryItem(inp) {
    $("customerName").value = inp.customerName || "";
    state.inputMode = inp.inputMode;
    document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === inp.inputMode));
    $("consumptionLabel").textContent = inp.inputMode === "vnd" ? "Tiền điện trung bình / tháng" : "Sản lượng điện tiêu thụ / tháng";
    $("consumptionUnit").textContent = inp.inputMode === "vnd" ? "VNĐ/th" : "kWh/th";
    $("quickMoneyChips").classList.toggle("hidden", inp.inputMode !== "vnd");
    $("consumptionInput").value = Number(inp.rawValue).toLocaleString("vi-VN");
    state.customerType = inp.customerType;
    document.querySelectorAll("#customerTypeGroup .opt-card").forEach((c) => c.classList.toggle("active", c.dataset.type === inp.customerType));
    $("voltageField").classList.toggle("hidden", inp.customerType === "residential");
    state.voltage = inp.voltage;
    document.querySelectorAll("#voltageGroup .opt-card").forEach((c) => c.classList.toggle("active", c.dataset.voltage === inp.voltage));
    selectPhase(inp.phase);
    $("yieldInput").value = inp.yieldPerDay;
    setSliders(inp.pctDay, inp.pctEve, inp.pctNight);
    runCalculation(true);
    showToast("Đã nạp lại dữ liệu phương án");
  }

  // --- Settings ---
  function populateSettingsForm() {
    $("setCompany").value = settings.brand.companyName;
    $("setConsultant").value = settings.brand.consultantName;
    $("setHotline").value = settings.brand.hotline;
    $("setOngrid1P").value = (settings.pricing.ongrid1P / 1e6).toFixed(1);
    $("setOngrid3P").value = (settings.pricing.ongrid3P / 1e6).toFixed(1);
    $("setHybrid1P").value = (settings.pricing.hybrid1P / 1e6).toFixed(1);
    $("setHybrid3P").value = (settings.pricing.hybrid3P / 1e6).toFixed(1);
    $("setBatteryPrice").value = (settings.pricing.batteryPerKwh / 1e6).toFixed(1);
    $("setPanelWatt").value = settings.panelWatt;
    $("setVatRate").value = settings.vatRate;
  }

  function saveSettingsFromForm() {
    settings.brand.companyName = $("setCompany").value.trim() || "Tính toán NLMT";
    settings.brand.consultantName = $("setConsultant").value.trim() || "Kỹ sư tư vấn";
    settings.brand.hotline = $("setHotline").value.trim() || "";
    settings.pricing.ongrid1P = (parseFloat($("setOngrid1P").value) || 11.5) * 1e6;
    settings.pricing.ongrid3P = (parseFloat($("setOngrid3P").value) || 10.5) * 1e6;
    settings.pricing.hybrid1P = (parseFloat($("setHybrid1P").value) || 13.5) * 1e6;
    settings.pricing.hybrid3P = (parseFloat($("setHybrid3P").value) || 13.0) * 1e6;
    settings.pricing.batteryPerKwh = (parseFloat($("setBatteryPrice").value) || 4.6) * 1e6;
    settings.panelWatt = parseInt($("setPanelWatt").value, 10) || 580;
    settings.vatRate = parseFloat($("setVatRate").value) || 8;

    localStorage.setItem(STORAGE_SETTINGS, JSON.stringify({
      brand: settings.brand,
      pricing: settings.pricing,
      panelWatt: settings.panelWatt,
      vatRate: settings.vatRate
    }));
    applyBrandHeader();
    renderTariffReference();
    runCalculation(false);
    showToast("Đã lưu cài đặt thành công!");
  }

  function renderTariffReference() {
    const vat = settings.vatRate;
    $("tariffRefBox").innerHTML = `
      <div style="margin-bottom:6px"><strong>Sinh hoạt 5 bậc (chưa ${vat}% VAT):</strong> 1.901 | 2.289 | 2.894 | 3.456 | 3.844 đ/kWh</div>
      <div style="margin-bottom:6px"><strong>Kinh doanh Hạ áp:</strong> BT 3.089 | TĐ 1.880 | CĐ 5.313 đ/kWh</div>
      <div style="margin-bottom:6px"><strong>Sản xuất Hạ áp:</strong> BT 1.966 | TĐ 1.274 | CĐ 3.586 đ/kWh</div>
      <div style="color:#64748B;font-size:11.5px">Khung giờ QĐ 963/QĐ-BCT: Cao điểm 17:30–22:30 (T2–T7); Thấp điểm 00:00–06:00 hằng ngày.</div>
    `;
  }

  // --- Offline Canvas Consultation Card Generator (PNG for Zalo) ---
  function generateQuoteCardImage() {
    if (!state.lastResult) return;
    const res = state.lastResult;
    const pkg = res.packages[state.selectedPkgIdx];

    const W = 900, H = 1280;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    // Background
    ctx.fillStyle = "#F1F5F9";
    ctx.fillRect(0, 0, W, H);

    // Header gradient
    const grad = ctx.createLinearGradient(0, 0, W, 220);
    grad.addColorStop(0, "#0F172A");
    grad.addColorStop(1, "#1E3A5F");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 220);

    // Accent strip
    ctx.fillStyle = "#F59E0B";
    ctx.fillRect(0, 220, W, 10);

    ctx.fillStyle = "#FDE68A";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("PHIẾU TƯ VẤN PHƯƠNG ÁN ĐIỆN MẶT TRỜI", 50, 74);

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "bold 42px sans-serif";
    ctx.fillText(settings.brand.companyName || "TÍNH TOÁN NLMT", 50, 134);

    ctx.fillStyle = "#CBD5E1";
    ctx.font = "22px sans-serif";
    const cust = res.input.customerName ? `Khách hàng: ${res.input.customerName}` : `Ngày lập: ${new Date().toLocaleDateString("vi-VN")}`;
    ctx.fillText(cust, 50, 182);

    function roundRectPath(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    // Card 1: Current Load
    function drawCard(x, y, w, h) {
      ctx.fillStyle = "#FFFFFF";
      roundRectPath(x, y, w, h, 20);
      ctx.fill();
      ctx.strokeStyle = "#E2E8F0";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    drawCard(40, 260, W - 80, 200);
    ctx.fillStyle = "#0F172A";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("1. HIỆN TRẠNG TIÊU THỤ ĐIỆN", 70, 306);

    ctx.font = "22px sans-serif";
    ctx.fillStyle = "#475569";
    ctx.fillText(`Đối tượng: ${getTypeLabel(res.input.customerType, res.input.voltage)} • Điện ${res.input.phase} Pha`, 70, 352);
    ctx.fillText(`Phân bổ ngày/tối/đêm: ${res.input.pctDay}% / ${res.input.pctEve}% / ${res.input.pctNight}%  •  ${res.input.yieldPerDay}h nắng/ngày`, 70, 390);
    ctx.fillStyle = "#EA580C";
    ctx.font = "bold 26px sans-serif";
    ctx.fillText(`Hóa đơn hiện tại: ${fmtInt(res.monthlyBill)} đ/tháng (~${fmtInt(res.monthlyKwh)} kWh)`, 70, 434);

    // Card 2: Recommended Package
    drawCard(40, 490, W - 80, 430);
    ctx.fillStyle = "#0F172A";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("2. CẤU HÌNH ĐỀ XUẤT: " + pkg.shortName.toUpperCase(), 70, 536);

    const rows = [
      ["Hệ tấm pin năng lượng", `${fmtDec(pkg.kwp, 2)} kWp (${pkg.panelCount} tấm ${settings.panelWatt}Wp)`],
      ["Diện tích mái yêu cầu", `~${pkg.areaM2} m²`],
      ["Biến tần (Inverter)", `${pkg.isHybrid ? "Hybrid" : "Hòa lưới bám tải"} ${pkg.phase} pha – ${pkg.invKw} kW`],
      ["Pin lưu trữ LiFePO4", pkg.batteryKwh > 0 ? `${pkg.batteryKwh} kWh (dự phòng ~${fmtDec(pkg.backupHours, 1)}h)` : "Không lưu trữ"],
      ["Sản lượng thực dùng", `~${fmtInt(pkg.usableMonthlyKwh)} kWh / tháng`],
      ["Chi phí đầu tư dự kiến", `${fmtTrieu(pkg.capex)} (ước tính)`]
    ];

    let ry = 590;
    rows.forEach(([k, v]) => {
      ctx.fillStyle = "#64748B";
      ctx.font = "22px sans-serif";
      ctx.fillText(k, 70, ry);
      ctx.fillStyle = "#0F172A";
      ctx.font = "bold 23px sans-serif";
      const tw = ctx.measureText(v).width;
      ctx.fillText(v, W - 70 - tw, ry);
      ctx.strokeStyle = "#F1F5F9";
      ctx.beginPath();
      ctx.moveTo(70, ry + 16);
      ctx.lineTo(W - 70, ry + 16);
      ctx.stroke();
      ry += 52;
    });

    // Card 3: Financial Highlight Box
    ctx.fillStyle = "#ECFDF5";
    roundRectPath(40, 950, W - 80, 190, 20);
    ctx.fill();
    ctx.strokeStyle = "#10B981";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#065F46";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText("3. HIỆU QUẢ KINH TẾ DỰ KIẾN", 70, 996);

    ctx.fillStyle = "#059669";
    ctx.font = "bold 36px sans-serif";
    ctx.fillText(`Tiết kiệm: ${fmtTrieu(pkg.monthlySavings)} / tháng (-${fmtDec(pkg.savePct, 0)}%)`, 70, 1052);

    ctx.fillStyle = "#064E3B";
    ctx.font = "23px sans-serif";
    const net10 = pkg.cashflow10y[pkg.cashflow10y.length - 1].cumulative;
    ctx.fillText(`Thời gian hoàn vốn: ~${fmtDec(pkg.paybackYears, 1)} năm   |   Lãi ròng 10 năm: +${fmtTrieu(Math.max(0, net10))}`, 70, 1102);

    // Footer
    ctx.fillStyle = "#0F172A";
    ctx.fillRect(0, H - 105, W, 105);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "bold 24px sans-serif";
    ctx.fillText(`Tư vấn: ${settings.brand.consultantName}`, 50, H - 58);
    ctx.fillStyle = "#FDE68A";
    ctx.fillText(`Hotline / Zalo: ${settings.brand.hotline}`, 50, H - 24);

    const dataUrl = canvas.toDataURL("image/png");
    $("exportPreviewImg").src = dataUrl;
    $("btnDownloadPng").href = dataUrl;
    $("exportModal").classList.add("open");
  }

  document.addEventListener("DOMContentLoaded", initUI);
})();
