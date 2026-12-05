"use strict";

(() => {
  const activeStates = new Set(["queued", "claimed", "running", "stopping"]);
  const labels = {
    queued: "Đang chờ bộ điều khiển", claimed: "Thiết bị đã nhận lệnh",
    running: "Thiết bị báo đang chạy", stopping: "Đang chờ thiết bị dừng",
    completed: "Hoàn thành", stopped: "Đã dừng", expired: "Hết hạn / mất phản hồi",
  };
  const panels = [...document.querySelectorAll("[data-pump]")];
  let busy = false;
  let refreshing = false;
  let latest = null;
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

  function renderPumps() {
    for (const panel of panels) {
      const mode = panel.dataset.pump;
      const rows = latest?.[mode] ?? [];
      const active = rows.find(row => activeStates.has(row.state));
      const any = latest && [...latest.irrigation, ...latest.spray].some(row => activeStates.has(row.state));
      panel.querySelector("[data-controller]").textContent = latest
        ? latest.online ? "Bộ điều khiển trực tuyến" : "Bộ điều khiển ngoại tuyến"
        : "Chưa đọc được bộ điều khiển";
      panel.querySelector(".pump-state").textContent = active ? labels[active.state] : latest
        ? rows.length ? "Lần gần nhất · " + labels[rows[0].state] : "Chưa có lệnh"
        : "Hãy kiểm tra kết nối hoặc cấu hình D1.";
      panel.querySelector("[type=submit]").disabled = busy || !latest?.online || any;
      panel.querySelector("[data-stop]").disabled = busy || (latest !== null && !active);
      const list = document.querySelector(`[data-history="${mode}"]`);
      list.replaceChildren(...(rows.length ? rows : [null]).map(row => {
        const item = document.createElement("li");
        item.textContent = row
          ? `${date(row.requested_at)} · ${row.seconds} giây đã yêu cầu · ${labels[row.state]} · ${row.requested_by}`
          : latest ? "Chưa có lượt nào." : "Lịch sử chưa sẵn sàng.";
        return item;
      }));
    }
    const raw = state.data?.devices?.[0]?.soil_raw;
    document.querySelector("[data-soil]").textContent = raw == null
      ? "Chưa có số đo đất." : `Đất ${raw} ADC · Giá trị cảm biến thô`;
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

  async function control(panel, actionName) {
    if (busy) return;
    const form = panel.querySelector("form");
    busy = true;
    renderPumps();
    try {
      const body = actionName === "start"
        ? { action: actionName, seconds: form.elements.seconds.valueAsNumber,
          confirmed: Boolean(form.elements.confirmed?.checked) }
        : { action: "stop" };
      latest = await api("/api/pumps/" + panel.dataset.pump, {
        method: "POST", body, signal: AbortSignal.timeout(7000),
      });
      if (form.elements.confirmed) form.elements.confirmed.checked = false;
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
    if (state.page === "mobile") refreshPush();
    refreshPumps();
    openAlert();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(error => console.warn(error.name));
  setInterval(refreshPumps, 2000);
})();
