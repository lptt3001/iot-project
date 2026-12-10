"use strict";

(() => {
  const activeStates = new Set(["queued", "claimed", "running", "stopping"]);
  const labels = {
    queued: "Chờ giao lệnh", claimed: "Đã giao lệnh",
    running: "Thiết bị báo đang chạy", stopping: "Đang chờ thiết bị dừng",
    completed: "Thiết bị xác nhận hoàn thành", stopped: "Thiết bị xác nhận đã dừng", expired: "Hết hạn",
  };
  const reasons = {
    RAIN_WET: "Cảm biến mưa ướt", RAIN_STALE: "Số đo mưa đã cũ",
    RAIN_UNKNOWN: "Chưa có số đo mưa hợp lệ", LOCAL_RAIN: "Trạm phát hiện cảm biến mưa ướt",
    POLL_FAILED: "Trạm mất kết nối", TIMER_ERROR: "Lỗi hẹn giờ trên trạm",
    OPERATOR_STOP: "Người vận hành yêu cầu dừng", AUTOMATIC_DISABLED: "Đã tắt phun tự động",
    CROP_CHANGED: "Đã chuyển hồ sơ cây của trạm",
    DEMO_DISABLED: "Phun nước thử chưa được mở",
    SCHEDULE_MISSED: "Đã quá giờ hẹn", PUMP_OFFLINE: "Bộ bơm ngoại tuyến", PUMP_BUSY: "Bộ bơm đang bận",
  };
  const panels = [...document.querySelectorAll("[data-pump]")];
  const waterForms = [...document.querySelectorAll("[data-water]")];
  const waterRequests = new WeakMap();
  const bottleCapacityMl = 500;
  const bottle = document.querySelector("[data-spray-bottle]");
  const bottleAmount = bottle?.querySelector("[data-bottle-ml]");
  const bottleNote = bottle?.querySelector("[data-bottle-note]");
  const bottleSlider = bottle?.querySelector("input[name=level]");
  const bottleSave = bottle?.querySelector("button[type=submit]");
  const bottleCancel = bottle?.querySelector("[data-bottle-cancel]");
  let bottleDraft = null;
  const ml = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
  let busy = false;
  let refreshing = false;
  let latest = null;
  let sampleHistory = [];
  let registration;
  let publicKey;
  let installedPrompt;
  let pushLoading = false;
  let openingAlert = false;
  const status = document.querySelector("#push-status");
  const enable = document.querySelector("#push-enable");
  const test = document.querySelector("#push-test");
  const disable = document.querySelector("#push-disable");
  const install = document.querySelector("#pwa-install");
  const irrigationForm = document.querySelector("#irrigation-form");
  const cropSelect = document.querySelector("#irrigation-crop");
  let irrigationConfig;
  let irrigationBusy=false;
  const irrigationStages={
    choose_crop:"Chọn hồ sơ cây để thiết lập tưới.", manual:"Đang ở chế độ thủ công.",
    calibration:"Cần hiệu chuẩn hai mốc ADC.", missing:"Chờ đủ ba số đo mới.",
    outside:"Nhiệt độ hoặc độ ẩm không khí ngoài khoảng cho phép.",
    wet:"Đất đã đạt ngưỡng dừng.", dry:"Đất dưới ngưỡng bật tưới.",
    hold:"Độ ẩm đất nằm giữa hai ngưỡng.",
  };

  function renderIrrigation(data, updateForm) {
    const {metrics,crops,crop_id:cropId}=data;
    const selected=crops.find(crop=>crop.id===cropId);
    const fmt=(value,unit)=>value==null?"—":`${number(value,1)} ${unit}`;
    document.querySelector("#irrigation-soil").textContent=fmt(metrics.soil_percent,"%");
    document.querySelector("#irrigation-adc").textContent=metrics.soil_raw?fmt(metrics.soil_raw.value,"ADC"):"";
    document.querySelector("#irrigation-rh").textContent=fmt(metrics.air_humidity_pct?.value,"% RH");
    document.querySelector("#irrigation-temp").textContent=fmt(metrics.temperature_c?.value,"°C");
    document.querySelector("#irrigation-summary").textContent=
      `${selected?.name ?? "Chưa chọn hồ sơ mới"} · ${irrigationStages[data.status]}`;
    document.querySelector("#irrigation-mode").textContent=selected
      ? `${data.enabled?"Tự động":"Thủ công"} · Côn trùng theo dõi: ${selected.pests.join(", ")}.` : "";
    if(!updateForm)return;
    irrigationConfig=data;
    cropSelect.replaceChildren(new Option("Chọn cây",""),...crops.map(crop=>new Option(crop.name,crop.id)));
    cropSelect.value=selected?.id??"";
    for(const input of irrigationForm.querySelectorAll('input[type="number"]')){
      input.value=data.settings?.[input.name]??data.calibration?.[input.name]??"";
      input.disabled=!data.settings;
    }
    irrigationForm.elements.enabled.checked=data.enabled;
    irrigationForm.elements.enabled.disabled=!data.settings;
    irrigationForm.querySelector('[type="submit"]').disabled=!data.settings;
  }

  async function loadIrrigation(updateForm=false) {
    const data=await api("/api/irrigation",{signal:AbortSignal.timeout(4000)});
    if(!irrigationBusy) renderIrrigation(data,updateForm || !irrigationConfig);
  }

  async function changeIrrigation(path,body) {
    if(irrigationBusy)return;
    irrigationBusy=true;
    try{
      const data=await api(path,{method:"PUT",body,signal:AbortSignal.timeout(7000)});
      renderIrrigation(data,true);
      toast("Đã lưu thiết lập tưới.");
    }catch(error){
      if(irrigationConfig)cropSelect.value=irrigationConfig.settings?irrigationConfig.crop_id:"";
      toast(error.message,true);
    }finally{irrigationBusy=false;}
  }

  cropSelect.addEventListener("change",()=>{
    if(cropSelect.value&&irrigationConfig)changeIrrigation("/api/irrigation/crop",{
      crop_id:cropSelect.value,revision:irrigationConfig.profile_revision,
    });
  });
  irrigationForm.addEventListener("submit",event=>{
    event.preventDefault();
    if(!irrigationConfig?.settings)return;
    const fields=irrigationForm.elements;
    const inputValue=name=>fields[name].value===""?null:fields[name].valueAsNumber;
    const {crop_id,profile_revision,soil_revision,revision}=irrigationConfig;
    changeIrrigation("/api/irrigation",{crop_id,profile_revision,soil_revision,revision,
      enabled:fields.enabled.checked,settings:Object.fromEntries(Object.keys(irrigationConfig.settings).map(key=>[key,inputValue(key)])),
      calibration:{dry_raw:inputValue("dry_raw"),wet_raw:inputValue("wet_raw")},
    });
  });
  document.querySelector("#irrigation-reload").addEventListener("click",()=>
    loadIrrigation(true).catch(error=>toast(error.message,true)));

  function runLabel(row) {
    if (row.state === "expired" && row.claimed_at != null) {
      return row.device_outcome
        ? `Hết hạn · xác nhận muộn: ${row.device_outcome === "completed" ? "hoàn thành" : "đã dừng"}`
        : "Mất xác nhận từ thiết bị";
    }
    if (row.state === "stopped" && !row.device_outcome) {
      return row.water_ml === 0 ? "Đã hủy trước khi giao" : "Đã dừng";
    }
    return labels[row.state] ?? row.state;
  }

  function waterSummary(water) {
    if (!water?.refill || !water.calibration) return "Chưa đủ dữ liệu. Hãy ghi lần châm và hiệu chuẩn phun.";
    const status = [`Còn khoảng ${ml.format(water.remaining_ml)} mL · ${water.remaining_runs} lượt chuẩn`];
    if (water.needs_reconciliation) status.push("Cần đối chiếu lượng nước của lượt chưa rõ");
    if (water.low) status.push("Sắp hết nước");
    return status.join(" · ");
  }

  function runLabel(row) {
    if (row.state === "expired" && row.claimed_at != null) {
      return row.device_outcome
        ? `Hết hạn · xác nhận muộn: ${row.device_outcome === "completed" ? "hoàn thành" : "đã dừng"}`
        : "Mất xác nhận từ thiết bị";
    }
    if (row.state === "stopped" && !row.device_outcome) {
      return row.water_ml === 0 ? "Đã hủy trước khi giao" : "Đã dừng";
    }
    return labels[row.state] ?? row.state;
  }

  function waterSummary(water) {
    if (!water?.refill || !water.calibration) return "Chưa đủ dữ liệu. Hãy ghi lần châm và hiệu chuẩn phun.";
    const status = [`Còn khoảng ${ml.format(water.remaining_ml)} mL · ${water.remaining_runs} lượt chuẩn`];
    if (water.needs_reconciliation) status.push("Cần đối chiếu lượng nước của lượt chưa rõ");
    if (water.low) status.push("Sắp hết nước");
    return status.join(" · ");
  }


  function hasActivePump(data) {
    return data && [...data.irrigation, ...data.spray].some(row => activeStates.has(row.state));
  }

  function renderSprayBottle(water, pumpActive) {
    const recorded = water?.refill && Number.isFinite(water.remaining_ml)
      ? Math.max(0, water.remaining_ml) : null;
    const remaining = bottleDraft ?? recorded;
    const level = Math.min(remaining ?? 0, bottleCapacityMl) / bottleCapacityMl;
    const fill = `${level * 100}%`;
    const amount = remaining === null ? "—" : ml.format(remaining);
    let note = "Ước tính từ mức đã ghi và lượng bơm đã xác nhận.";
    if (bottleDraft !== null) {
      note = pumpActive ? "Chờ lượt bơm kết thúc để lưu mức mới." : "Mức đang chỉnh chưa được lưu.";
    } else if (!water) {
      note = "Chưa đọc được lượng dung dịch.";
    } else if (remaining === null) {
      note = "Kéo thanh để ghi mức dung dịch thực tế.";
    } else if (remaining > bottleCapacityMl) {
      note = "Số ghi trong sổ bình vượt dung tích chai 500 mL.";
    } else if (!water.calibration) {
      note = "Mức đã ghi. Hiệu chuẩn bơm để hệ thống tự trừ sau mỗi lượt.";
    } else if (water.needs_reconciliation) {
      note = "Có lượt chưa rõ lượng bơm. Kiểm tra mức dung dịch thực tế.";
    }
    if (bottleAmount.textContent !== amount) bottleAmount.textContent = amount;
    if (bottleNote.textContent !== note) bottleNote.textContent = note;
    if (bottle.style.getPropertyValue("--spray-bottle-fill") !== fill) {
      bottle.style.setProperty("--spray-bottle-fill", fill);
    }
    bottle.toggleAttribute("data-has-liquid", level > 0);
    if (bottleSlider) {
      bottleSlider.value = String(Math.round(level * bottleCapacityMl));
      bottleSlider.setAttribute("aria-valuetext", bottleSlider.value + " mL");
      bottleSlider.disabled = !water || busy || pumpActive;
      bottleSave.disabled = bottleSlider.disabled || bottleDraft === null;
      bottleCancel.hidden = bottleDraft === null;
      bottleCancel.disabled = busy;
      bottle.toggleAttribute("data-editing", bottleDraft !== null);
    }
  }

  function renderPumpHistory(mode) {
    const list = document.querySelector(`[data-history="${mode}"]`);
    const rows = (latest?.[mode] ?? []).map(row => ({ at: row.requested_at, pump: row }));
    if (mode === "spray") {
      for (const sample of sampleHistory) rows.push({ at: sample.at, sample });
      rows.sort((left, right) => right.at - left.at);
    }
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.textContent = latest ? "Chưa có lượt nào." : "Lịch sử chưa sẵn sàng.";
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...rows.map(({ pump: row, sample }) => {
      if (sample) return sampleHistoryItem(sample);
      const item = document.createElement("li");
      const detail = [date(row.requested_at), `${row.seconds} giây yêu cầu`, runLabel(row), row.requested_by];
      if (row.stop_requested_at != null) detail.push(`Yêu cầu dừng lúc ${date(row.stop_requested_at)}`);
      for (const reason of new Set([reasons[row.reason_code], reasons[row.device_reason_code]])) {
        if (reason) detail.push(reason);
      }
      if (row.actual_on_ms != null) detail.push(`Relay bật ${row.actual_on_ms} ms`);
      else if (row.observed_on_ms > 0) detail.push(`Đã ghi ${ml.format(row.observed_on_ms / 1000)} giây chạy`);
      if (mode === "spray" || latest.water?.refill?.shared) {
        if (row.water_ml != null) detail.push(`${ml.format(row.water_ml)} mL`);
        else if (row.estimated_water_ml != null) detail.push(`Đã trừ tạm ${ml.format(row.estimated_water_ml)} mL`);
        else if (!activeStates.has(row.state)) detail.push("Chưa trừ nước vì thiếu thời gian chạy hoặc hiệu chuẩn");
      }
      item.textContent = detail.join(" · ");
      return item;
    }));
  }

  function renderPumps() {
    const pumpActive = hasActivePump(latest);
    for (const panel of panels) {
      const mode = panel.dataset.pump;
      const rows = latest?.[mode] ?? [];
      const active = rows.find(row => activeStates.has(row.state));
      panel.querySelector("[data-controller]").textContent = latest?.online
        ? "Bộ bơm đã kết nối" : latest?.seen_at != null
          ? `Ngoại tuyến · Lần cuối ${date(latest.seen_at)}`
          : latest ? "Đang chờ bộ bơm kết nối" : "Chưa đọc được bộ điều khiển";
      panel.querySelector(".pump-state").textContent = active ? runLabel(active) : latest
        ? rows.length ? "Lần gần nhất · " + runLabel(rows[0]) : "Chưa có lệnh"
        : "Hãy kiểm tra kết nối hoặc cấu hình D1.";
      const guard = latest?.spray_guard;
      const blocked = mode === "spray" && (!guard?.allows_start || !latest?.spray_demo_available);
      if (mode === "spray") {
        const rain = guard?.detail ?? (guard?.allows_start
          ? "Mẫu mưa mới nhất xác nhận khô." : "Chưa đọc được trạng thái mưa.");
        const reading = guard?.rain_do == null ? rain : `${rain} (DO ${guard.rain_do})`;
        panel.querySelector("[data-spray-guard]").textContent = latest?.spray_demo_available === false
          ? `${reading} Máy chủ chưa mở phun nước thử.` : reading;
      }
      panel.querySelector("[type=submit]").disabled = busy || !latest?.online || pumpActive || blocked;
      panel.querySelector("[data-stop]").disabled = busy || (latest !== null && !active);
      renderPumpHistory(mode);
    }
    document.querySelector("[data-water-summary]").textContent =
      latest ? waterSummary(latest.water) : "Chưa đọc được số liệu bình nước.";
    if (bottle) renderSprayBottle(latest?.water, pumpActive);
    if (state.page === "spray" && latest) {
      const lastRun = latest.spray.find(run => run.actual_on_ms > 0);
      const key = (latest.water?.refill?.id ?? "") + ":" + (lastRun?.id ?? "");
      if (lastChartKey !== undefined && key !== lastChartKey) loadSprayChart();
      lastChartKey = key;
    }
    const raw = state.data?.devices?.[0]?.soil_raw;
    document.querySelector("[data-soil]").textContent = raw == null
      ? "Chưa có số đo đất." : `Đất ${raw} ADC · Giá trị cảm biến thô`;
  }

  async function saveWater(form) {
    const resource = form.dataset.water;
    const adjusting = resource === "level";
    if (adjusting && (bottleDraft === null || !latest || busy || hasActivePump(latest))) return;
    const data = new FormData(form);
    const body = adjusting ? { remaining_ml: bottleDraft } :
      { mode: data.get("mode"), standard_ms: Number(data.get("seconds")) * 1000,
        samples_ml: [Number(data.get("sample"))], linear: data.has("linear") };
    const payload = JSON.stringify(body);
    if (waterRequests.get(form)?.payload !== payload) {
      waterRequests.set(form, { payload, id: crypto.randomUUID() });
    }
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    if (adjusting) {
      busy = true;
      renderPumps();
    }
    try {
      const water = await api("/api/pumps/water/" + resource, {
        method: "POST", body: { ...body, request_id: waterRequests.get(form).id },
        signal: AbortSignal.timeout(7000),
      });
      if (latest) latest = { ...latest, water };
      waterRequests.delete(form);
      if (adjusting) {
        bottleDraft = null;
        toast("Đã lưu mức dung dịch.");
      } else {
        form.reset();
        toast("Đã lưu hiệu chuẩn.");
      }
      renderPumps();
    } catch (error) {
      toast(error.message, true);
    } finally {
      if (adjusting) {
        busy = false;
        renderPumps();
      } else {
        button.disabled = false;
      }
      refreshPumps();
    }
  }

  bottleSlider?.addEventListener("input", () => {
    bottleDraft = bottleSlider.valueAsNumber;
    renderSprayBottle(latest?.water, hasActivePump(latest));
  });

  bottleCancel?.addEventListener("click", () => {
    bottleDraft = null;
    renderSprayBottle(latest?.water, hasActivePump(latest));
  });

  for (const form of waterForms) form.addEventListener("submit", event => {
    event.preventDefault();
    saveWater(form);
  });


  const schedulePanels = [...document.querySelectorAll("[data-device-schedule]")];
  const scheduleTime = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short",
  });
  const sprayScheduleTime = new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  let scheduleData;
  let scheduleBusy = false;
  let scheduleLoading = false;
  const hhmm = minutes => [Math.floor(minutes / 60), minutes % 60]
    .map(part => String(part).padStart(2, "0")).join(":");

  function renderSchedules(fillLed = false) {
    for (const panel of schedulePanels) {
      const kind = panel.dataset.deviceSchedule;
      const form = panel.querySelector("form");
      const status = panel.querySelector(".schedule-status");
      if (kind === "led") {
        const led = scheduleData?.led;
        if (!led) continue;
        if (fillLed) {
          form.elements.on.value = hhmm(led.on_min);
          form.elements.off.value = hhmm(led.off_min);
          form.elements.enabled.checked = Boolean(led.enabled);
        }
        const timing = led.enabled
          ? `Bật ${hhmm(led.on_min)} · Tắt ${hhmm(led.off_min)} · Giờ Việt Nam`
          : "Lịch đèn đang tắt";
        status.textContent = `${timing} · ${led.synced_to_station ? "ESP32 đã lưu lịch" : "Chờ ESP32 lưu lịch"}`;
        continue;
      }
      const job = scheduleData?.spray;
      const pending = job?.status === "pending";
      const due = pending && (job.reason_code || job.run_at <= Date.now());
      const statuses = { pending: due ? "Đến giờ · Đang chờ trạm" : "Đã hẹn",
        queued: job?.pump_state ? runLabel({ ...job, state: job.pump_state }) : "Đang chờ giao lệnh",
        skipped: "Đã bỏ qua", cancelled: "Đã hủy" };
      const reasonCode = job?.device_reason_code ?? job?.pump_reason ?? job?.reason_code;
      const reason = reasons[reasonCode] ?? { DEVICE_UNCONFIRMED: "Mất xác nhận từ thiết bị",
        QUEUE_EXPIRED: "Trạm chưa nhận lệnh" }[reasonCode];
      const summary = job ? [
        `Giờ hẹn ${sprayScheduleTime.format(job.run_at)} (giờ Việt Nam)`,
        `${job.seconds} giây`, statuses[job.status], reason,
      ].filter(Boolean).join(" · ") : "Chưa có lịch phun.";
      if (status.textContent !== summary) status.textContent = summary;
      const fields = panel.querySelector("[data-spray-schedule-fields]");
      fields.hidden = pending;
      fields.disabled = scheduleBusy || !scheduleData || pending;
      form.querySelector('[type="submit"]').disabled = fields.disabled || !form.elements.confirmed.checked;
      const cancel = panel.querySelector("[data-cancel-schedule]");
      cancel.hidden = !pending;
      cancel.disabled = scheduleBusy;
    }
  }

  async function loadSchedules(fillLed = true) {
    if (scheduleLoading || scheduleBusy) return;
    scheduleLoading = true;
    const previous = scheduleData;
    try {
      const result = await api("/api/schedules", { signal: AbortSignal.timeout(7000) });
      if (scheduleBusy || scheduleData !== previous) return;
      scheduleData = result;
      renderSchedules(fillLed);
      document.querySelector("[data-spray-schedule-sync]").hidden = true;
    } catch (error) {
      if (scheduleBusy || scheduleData !== previous) return;
      if (state.page === "spray" && scheduleData) {
        const sync = document.querySelector("[data-spray-schedule-sync]");
        const message = "Chưa cập nhật được lịch phun. Đang thử lại…";
        if (sync.textContent !== message) sync.textContent = message;
        sync.hidden = false;
      } else {
        for (const panel of schedulePanels) {
          const status = panel.querySelector(".schedule-status");
          if (status.textContent !== error.message) status.textContent = error.message;
        }
      }
    } finally {
      scheduleLoading = false;
    }
  }

  async function saveSchedule(kind, body) {
    if (scheduleBusy) return;
    scheduleBusy = true;
    renderSchedules();
    let saved = false;
    try {
      scheduleData = await api("/api/schedules/" + kind, { method: "PUT", body, signal: AbortSignal.timeout(7000) });
      if (kind === "spray") {
        document.querySelector('[data-device-schedule="spray"] input[name="confirmed"]').checked = false;
        document.querySelector("[data-spray-schedule-sync]").hidden = true;
      }
      saved = true;
      if (kind === "led") toast("Đã lưu trên web. Đang chờ ESP32 xác nhận.");
      else toast(body.action === "cancel" ? "Đã hủy lịch phun." : "Đã lưu lịch.");
    } catch (error) {
      toast(error.message, true);
    } finally {
      scheduleBusy = false;
      renderSchedules(true);
      if (!saved && kind === "spray") loadSchedules(false);
    }
  }

  for (const panel of schedulePanels) {
    const kind = panel.dataset.deviceSchedule;
    const form = panel.querySelector("form");
    form.addEventListener("submit", event => {
      event.preventDefault();
      const inputs = form.elements;
      const body = kind === "led"
        ? { on: inputs.on.value, off: inputs.off.value, enabled: inputs.enabled.checked }
        : { run_at_local: inputs.at.value, seconds: inputs.seconds.valueAsNumber, confirmed: inputs.confirmed.checked };
      saveSchedule(kind, body);
    });
    if (kind === "spray") {
      form.elements.confirmed.addEventListener("change", () => renderSchedules());
      panel.querySelector("[data-cancel-schedule]").addEventListener("click", () => {
        if (scheduleData?.spray?.status === "pending") {
          saveSchedule(kind, { action: "cancel", id: scheduleData.spray.id });
        }
      });
    }
  }



  const sprayChart = document.querySelector("[data-spray-chart]");
  const chartDayMs = 86400000;
  const chartOffset = 7 * 3600000;
  const chartDate = at => new Date(at).toISOString().slice(0, 10);
  const todayOnChart = () => Date.parse(chartDate(Date.now() + chartOffset) + "T00:00:00Z");
  const chartShortDate = at => chartDate(at).slice(5).split("-").reverse().join("/");
  const chartLongDate = at => chartDate(at).split("-").reverse().join("/");
  let chartDaysBack = 0;
  let chartRequest = 0;
  let lastChartKey;

  function sampleHistoryItem(event) {
    const item = document.createElement("li");
    item.className = "spray-sample-entry";
    const label = document.createElement("strong");
    label.className = event.kind;
    label.textContent = event.kind === "refill" ? "Nạp dung dịch · Mẫu" : "Đã phun · Mẫu";
    const volume = document.createElement("span");
    volume.textContent = `${ml.format(event.volume_ml)} mL`;
    const time = document.createElement("time");
    time.dateTime = new Date(event.at).toISOString();
    time.textContent = scheduleTime.format(event.at);
    if (event.seconds != null) time.textContent += ` · ${event.seconds} giây`;
    item.append(label, volume, time);
    return item;
  }

  function chartMaximum(value) {
    if (value <= 0) return 100;
    const magnitude = 10 ** Math.floor(Math.log10(value));
    return magnitude * [1, 2, 5, 10].find(step => magnitude * step >= value);
  }

  function chartReading(day) {
    const lines = [];
    if (!(day.sampleRefill || day.sampleSpray) || day.refill || day.spray || day.unmeasured) {
      lines.push(["refill", `Nạp ${ml.format(day.refill)} mL`], ["spray", `Phun ${ml.format(day.spray)} mL`]);
    }
    if (day.sampleRefill) lines.push(["refill", `Nạp mẫu ${ml.format(day.sampleRefill)} mL`]);
    if (day.sampleSpray) lines.push(["spray", `Phun mẫu ${ml.format(day.sampleSpray)} mL`]);
    if (day.unmeasured) lines.push(["", `${day.unmeasured} lượt phun chưa rõ lượng`]);
    return lines;
  }

  function renderSprayChart(end, events, samples) {
    const first = end - 29 * chartDayMs;
    const days = Array.from({ length: 30 }, (_, index) => ({
      at: first + index * chartDayMs, refill: 0, spray: 0, unmeasured: 0, sampleRefill: 0, sampleSpray: 0,
    }));
    const dayOf = event => days[Math.floor((event.at + chartOffset - first) / chartDayMs)];
    for (const event of events) {
      const day = dayOf(event);
      if (!day) continue;
      if (event.kind === "refill") day.refill += event.added_ml;
      if (event.kind === "spray") {
        if (event.ml == null) day.unmeasured++;
        else day.spray += event.ml;
      }
    }

    for (const event of samples) {
      const day = dayOf(event);
      if (!day) continue;
      if (event.kind === "refill") day.sampleRefill += event.volume_ml;
      else day.sampleSpray += event.volume_ml;
    }
    const totalVolume = day => day.refill + day.spray + day.sampleRefill + day.sampleSpray;
    sprayChart.querySelector("[data-chart-sample-legend]").hidden = samples.length === 0;
    const scale = sprayChart.querySelector("[data-chart-scale]");
    const bars = sprayChart.querySelector("[data-chart-bars]");
    const tooltip = sprayChart.querySelector("[data-chart-tooltip]");
    const previouslyFocused = bars.contains(document.activeElement) ? document.activeElement.dataset.day : null;
    const maximum = chartMaximum(Math.max(...days.map(totalVolume)));
    sprayChart.querySelector("[data-chart-range]").textContent =
      `${chartShortDate(first)} – ${chartLongDate(end)}`;
    sprayChart.querySelector('[data-range-step="1"]').disabled = chartDaysBack === 0;

    function textCell(value, tag = "span") {
      const cell = document.createElement(tag);
      cell.textContent = value;
      return cell;
    }

    scale.replaceChildren(
      textCell(ml.format(maximum) + " mL"), textCell(ml.format(maximum / 2)), textCell("0"),
    );
    sprayChart.querySelector("[data-chart-dates]").replaceChildren(
      ...[0, 7, 14, 21, 29].map(index => textCell(chartShortDate(days[index].at))),
    );

    function showDay(button, day) {
      tooltip.replaceChildren(
        textCell(chartLongDate(day.at), "strong"),
        ...chartReading(day).map(([kind, value]) => {
          const line = textCell(value);
          line.className = kind;
          return line;
        }),
      );
      tooltip.hidden = false;
      const margin = 5;
      const last = Math.max(margin, bars.clientWidth - tooltip.offsetWidth - margin);
      const right = button.offsetLeft + button.offsetWidth + margin;
      const left = button.offsetLeft - tooltip.offsetWidth - margin;
      tooltip.style.left = Math.max(margin, Math.min(last, right <= last ? right : left)) + "px";
    }

    tooltip.hidden = true;
    bars.replaceChildren(...days.map(day => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "spray-chart-day";
      button.dataset.day = chartDate(day.at);
      button.setAttribute("aria-label", [chartLongDate(day.at), ...chartReading(day).map(([, value]) => value)].join(", "));
      const stack = document.createElement("span");
      stack.className = "spray-chart-stack";
      stack.setAttribute("aria-hidden", "true");
      const segments = [
        ["refill", day.refill], ["refill sample", day.sampleRefill],
        ["spray", day.spray], ["spray sample", day.sampleSpray],
      ];
      for (const [kind, volume] of segments) {
        if (volume <= 0) continue;
        const segment = document.createElement("i");
        segment.className = "spray-chart-segment " + kind;
        segment.style.height = `${volume * 100 / maximum}%`;
        stack.append(segment);
      }
      if (day.unmeasured) {
        const marker = document.createElement("i");
        marker.className = "spray-chart-unmeasured";
        marker.style.bottom = `min(calc(100% - 4px), ${totalVolume(day) * 100 / maximum}%)`;
        stack.append(marker);
      }
      button.append(stack);
      button.addEventListener("pointerenter", () => showDay(button, day));
      button.addEventListener("pointerleave", () => {
        if (document.activeElement !== button) tooltip.hidden = true;
      });
      button.addEventListener("focus", () => showDay(button, day));
      button.addEventListener("blur", () => { tooltip.hidden = true; });
      button.addEventListener("click", () => showDay(button, day));
      button.addEventListener("keydown", event => {
        if (event.key === "Escape") tooltip.hidden = true;
        const next = event.key === "ArrowLeft" ? button.previousElementSibling
          : event.key === "ArrowRight" ? button.nextElementSibling : null;
        if (next) {
          event.preventDefault();
          next.focus();
        }
      });
      return button;
    }));
    if (previouslyFocused) bars.querySelector(`[data-day="${previouslyFocused}"]`)?.focus();
  }

  async function loadSprayChart() {
    if (!sprayChart) return;
    const request = ++chartRequest;
    const end = todayOnChart() - chartDaysBack * chartDayMs;
    const note = sprayChart.querySelector("[data-chart-note]");
    const empty = "Chưa có lượt nạp hoặc phun trong giai đoạn này.";
    sprayChart.setAttribute("aria-busy", "true");
    try {
      const data = await api("/api/spray/calendar?end=" + chartDate(end), { signal: AbortSignal.timeout(7000) });
      if (request !== chartRequest) return;
      sampleHistory = data.samples ?? [];
      renderSprayChart(end, data.events, sampleHistory);
      renderPumpHistory("spray");
      note.textContent = data.events.length || sampleHistory.length ? "" : empty;
    } catch (error) {
      if (request === chartRequest) note.textContent = error.message;
    } finally {
      if (request === chartRequest) sprayChart.removeAttribute("aria-busy");
    }
  }

  for (const step of sprayChart?.querySelectorAll("[data-range-step]") ?? []) {
    step.addEventListener("click", () => {
      chartDaysBack = Math.max(0, chartDaysBack - Number(step.dataset.rangeStep) * 30);
      loadSprayChart();
    });
  }

  async function refreshPumps() {
    if (document.hidden || refreshing || busy || !["irrigation", "spray"].includes(state.page)) return;
    refreshing = true;
    try {
      const result = await api("/api/pumps", { signal: AbortSignal.timeout(4000) });
      if (!busy) latest = result;
    } catch {
      if (!busy) latest = null;
    } finally {
      refreshing = false;
      renderPumps();
    }
  }

  function confirmSprayArea() {
    const dialog = document.querySelector("#spray-confirm-dialog");
    if (!dialog || dialog.open) return Promise.resolve(false);
    const form = dialog.querySelector("form");
    const checkbox = form.elements.safeArea;
    const confirmButton = form.querySelector('[value="confirm"]');
    form.reset();
    dialog.returnValue = "";
    confirmButton.disabled = true;
    checkbox.onchange = () => { confirmButton.disabled = !checkbox.checked; };
    return new Promise(resolve => {
      dialog.addEventListener("close", () => {
        resolve(dialog.returnValue === "confirm" && checkbox.checked);
      }, { once: true });
      dialog.showModal();
    });
  }

  async function control(panel, actionName) {
    if (busy) return;
    const form = panel.querySelector("form");
    const sprayStart = actionName === "start" && panel.dataset.pump === "spray";
    const seconds = form.elements.seconds.valueAsNumber;
    if (sprayStart) {
      if (!await confirmSprayArea()) return;
      if (busy || !latest?.online || hasActivePump(latest)) {
        toast("Bộ bơm đang bận hoặc ngoại tuyến. Chưa gửi lệnh phun.", true);
        return;
      }
    }
    busy = true;
    renderPumps();
    try {
      const body = actionName === "start"
        ? { action: actionName, seconds, confirmed: sprayStart }
        : { action: "stop" };
      latest = await api("/api/pumps/" + panel.dataset.pump, {
        method: "POST", body, signal: AbortSignal.timeout(7000),
      });
    } catch (error) {
      toast(error.message, true);
      latest = null;
    } finally {
      busy = false;
      renderPumps();
      refreshPumps();
    }
  }

  async function refreshPush() {
    if (pushLoading) return;
    pushLoading = true;
    enable.disabled = test.disabled = disable.disabled = true;
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        status.textContent = "Trình duyệt hiện tại chưa dùng được thông báo web. Trên Android, hãy mở trang bằng Chrome. Trên iPhone, hãy mở từ biểu tượng đã thêm vào màn hình chính.";
        return;
      }
      await navigator.serviceWorker.register("/sw.js");
      registration = await navigator.serviceWorker.ready;
      const [config, subscription] = await Promise.all([api("/api/push"), registration.pushManager.getSubscription()]);
      publicKey = config.publicKey;
      if (!publicKey) {
        status.textContent = "Máy chủ chưa cấu hình thông báo đẩy.";
        disable.disabled = !subscription;
        return;
      }
      const saved = subscription && await api("/api/push/status", {
        method: "POST", body: { endpoint: subscription.endpoint },
      });
      const enabled = Boolean(saved?.subscribed && Notification.permission === "granted");
      status.textContent = Notification.permission === "denied"
        ? "Thông báo bị chặn. Hãy mở quyền trong cài đặt của thiết bị."
        : enabled ? "Thiết bị này đã đăng ký nhận cảnh báo." : "Thiết bị này chưa đăng ký nhận cảnh báo.";
      enable.disabled = enabled || Notification.permission === "denied";
      test.disabled = !enabled;
      disable.disabled = !subscription;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      pushLoading = false;
    }
  }

  function decodeKey(value) {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
  }

  async function disablePush(reportFailure = true) {
    const current = registration ?? await navigator.serviceWorker?.getRegistration("/");
    const subscription = await current?.pushManager?.getSubscription();
    if (!subscription) return;
    try {
      await api("/api/push", { method: "DELETE", body: { endpoint: subscription.endpoint }, signal: AbortSignal.timeout(4000) });
    } catch (error) {
      if (reportFailure) throw error;
    } finally {
      await subscription.unsubscribe();
    }
  }

  async function openAlert() {
    const id = new URL(location.href).searchParams.get("alert");
    if (!id || openingAlert || state.page !== "alerts") return;
    openingAlert = true;
    try {
      const detail = await api("/api/alerts/" + encodeURIComponent(id));
      const dialog = document.querySelector("#push-alert");
      dialog.querySelector("h2").textContent = detail.title;
      dialog.querySelector("p").textContent = detail.message;
      dialog.querySelector("time").textContent = date(detail.triggered_at);
      if (!dialog.open) dialog.showModal();
    } catch (error) {
      toast(error.message, true);
    } finally {
      const url = new URL(location.href);
      url.searchParams.delete("alert");
      history.replaceState(null, "", url);
      openingAlert = false;
    }
  }

  for (const panel of panels) {
    panel.querySelector("form").addEventListener("submit", event => {
      event.preventDefault();
      control(panel, "start");
    });
    panel.querySelector("[data-stop]").addEventListener("click", () => control(panel, "stop"));
  }
  window.gardenDisablePush = disablePush;
  enable.addEventListener("click", async () => {
    enable.disabled = true;
    try {
      // Called directly from a tap for Safari's user activation requirement.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return;
      const subscription = await registration.pushManager.getSubscription() ??
        await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });
      await api("/api/push", { method: "POST", body: subscription.toJSON() });
    } catch (error) {
      toast(error.message, true);
    } finally {
      await refreshPush();
    }
  });
  disable.addEventListener("click", () => action(disable, async () => {
    await disablePush();
  }).then(refreshPush));
  test.addEventListener("click", () => action(test, async () => {
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;
    const { status: outcome } = await api("/api/push/test", {
      method: "POST", body: { endpoint: subscription.endpoint }, signal: AbortSignal.timeout(12000),
    });
    status.textContent = {
      accepted: "Dịch vụ Web Push đã tiếp nhận. Kiểm tra thông báo trên máy.",
      pending: "Tin thử đang chờ gửi lại.", failed: "Gửi tin thử thất bại.",
    }[outcome] ?? "Kiểm tra lại đăng ký thông báo.";
  }));
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installedPrompt = event;
    install.hidden = false;
  });
  install.addEventListener("click", async () => {
    if (installedPrompt) await installedPrompt.prompt();
    installedPrompt = null;
    install.hidden = true;
  });
  document.querySelector("#push-alert button").addEventListener("click", () => document.querySelector("#push-alert").close());
  document.addEventListener("garden-route", () => {
    if (state.page === "irrigation") loadIrrigation(true).catch(error=>toast(error.message,true));
    if (state.page === "mobile") refreshPush();
    if (["images", "spray"].includes(state.page)) loadSchedules();
    if (state.page === "spray") loadSprayChart();
    refreshPumps();
    openAlert();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(error => console.warn(error.name));
  setInterval(refreshPumps, 2000);
  setInterval(() => {
    if (state.page === "images" && !document.hidden && scheduleData?.led?.synced_to_station === 0) {
      loadSchedules(false);
    }
  }, 6000);
  function refreshSpraySchedule() {
    if (state.page === "spray" && !document.hidden) loadSchedules(false);
  }
  document.addEventListener("visibilitychange", refreshSpraySchedule);
  window.addEventListener("focus", refreshSpraySchedule);
  setInterval(refreshSpraySchedule, 8000);
  setInterval(()=>{
    if(state.page==="irrigation"&&!document.hidden&&!irrigationBusy)
      loadIrrigation().catch(()=>{document.querySelector("#irrigation-summary").textContent="Chưa cập nhật được số đo.";});
  }, 5000);
})();
