#include <ArduinoJson.h>
#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <driver/gpio.h>
#include <esp_timer.h>
#include <time.h>
#ifdef PTIT_PUMP_WOKWI
constexpr char PUMP_WIFI_SSID[] = "Wokwi-GUEST";
constexpr char PUMP_WIFI_PASSWORD[] = "";
constexpr char PUMP_ORIGIN[] = "http://host.wokwi.internal:8791";
constexpr char PUMP_TOKEN[] = "local-ptit-pump";
constexpr int IRRIGATION_PIN = 25;
constexpr int SPRAY_PIN = 25;
#elif __has_include("pump_config.h")
#include "pump_config.h"
#else
#include "pump_config.example.h"
#endif

#ifndef PUMP_RAIN_PIN
#define PUMP_RAIN_PIN 14
#endif

enum class RelayState { idle, running, completed, stopped };
struct RunReport {
  RelayState state = RelayState::idle;
  int64_t startedUs = 0;
  int64_t deadlineUs = 0;
  uint32_t actualOnMs = 0;
  const char* reason = nullptr;
  bool spray = false;
};

static String runId;
static RunReport run;
static portMUX_TYPE relayLock = portMUX_INITIALIZER_UNLOCKED;
static uint32_t lastPoll;
static esp_timer_handle_t stopTimer;
static esp_timer_handle_t rainTimer;
static bool ready;
#ifdef PTIT_PUMP_WOKWI
static WiFiClient connection;
#else
static WiFiClientSecure connection;
#endif
static HTTPClient http;

static void allOff() {
  gpio_set_level(static_cast<gpio_num_t>(IRRIGATION_PIN), 0);
  if (SPRAY_PIN != IRRIGATION_PIN) gpio_set_level(static_cast<gpio_num_t>(SPRAY_PIN), 0);
}

static bool wet() {
  return gpio_get_level(static_cast<gpio_num_t>(PUMP_RAIN_PIN)) == 0;
}

// Both timer callbacks and the network loop use the same relay state.
static void finishLocked(RelayState state, const char* reason) {
  allOff();
  run.actualOnMs = static_cast<uint32_t>((esp_timer_get_time() - run.startedUs + 500) / 1000);
  run.state = state;
  run.reason = reason;
}

static void checkRelayLocked() {
  if (run.state != RelayState::running) return;
  if (esp_timer_get_time() >= run.deadlineUs) finishLocked(RelayState::completed, nullptr);
  else if (run.spray && wet()) finishLocked(RelayState::stopped, "LOCAL_RAIN");
}

static void monitorRelay(void*) {
  portENTER_CRITICAL(&relayLock);
  checkRelayLocked();
  portEXIT_CRITICAL(&relayLock);
}

static RunReport snapshot() {
  portENTER_CRITICAL(&relayLock);
  RunReport report = run;
  if (report.state == RelayState::running) {
    const auto measuredUs = min(esp_timer_get_time(), report.deadlineUs) - report.startedUs;
    report.actualOnMs = static_cast<uint32_t>(measuredUs / 1000);
  }
  portEXIT_CRITICAL(&relayLock);
  return report;
}

static const char* stateName(RelayState state) {
  switch (state) {
    case RelayState::running: return "running";
    case RelayState::completed: return "completed";
    case RelayState::stopped: return "stopped";
    default: return "idle";
  }
}

static void reportPoll(int status, const char* detail) {
  static int lastStatus = 0;
  static uint32_t lastReport;
  if (status == lastStatus && millis() - lastReport < 5000) return;
  lastStatus = status;
  lastReport = millis();
  Serial.printf("PUMP /pumps/poll: %s (%d)\n", detail, status);
}

static bool exchange(const RunReport& report, JsonDocument& reply) {
  if (WiFi.status() != WL_CONNECTED) {
    connection.stop();
    reportPoll(-100, "waiting for Wi-Fi");
    return false;
  }
#ifndef PTIT_PUMP_WOKWI
  if (!*PUMP_ROOT_CA || time(nullptr) < 1700000000) {
    reportPoll(-101, !*PUMP_ROOT_CA ? "missing HTTPS certificate" : "waiting for clock sync");
    return false;
  }
#endif
  static const String url = String(PUMP_ORIGIN) + "/device/v1/station-001/pumps/poll";
  if (!http.begin(connection, url)) {
    connection.stop();
    reportPoll(-102, "invalid Worker URL");
    return false;
  }
  http.addHeader("Authorization", String("Bearer ") + PUMP_TOKEN);
  http.addHeader("Content-Type", "application/json");
  JsonDocument request;
  request["state"] = stateName(report.state);
  if (runId.length()) request["id"] = runId;
  if (report.state == RelayState::running) request["elapsed_on_ms"] = report.actualOnMs;
  if (report.state == RelayState::completed || report.state == RelayState::stopped) {
    request["actual_on_ms"] = report.actualOnMs;
    if (report.reason) request["reason_code"] = report.reason;
  }
  String body;
  serializeJson(request, body);
  const int code = http.POST(body);
  const bool parsed = code == 200 && !deserializeJson(reply, http.getString())
    && reply["action"].is<const char*>();
  http.end();
  if (!parsed) connection.stop();
  if (code == 200 && !parsed) reportPoll(-103, "invalid Worker reply");
  else reportPoll(code, code > 0 ? "HTTP" : "transport error");
  return parsed;
}

void setup() {
  Serial.begin(115200);
  if (!GPIO_IS_VALID_GPIO(PUMP_RAIN_PIN) || PUMP_RAIN_PIN == SPRAY_PIN ||
      PUMP_RAIN_PIN == IRRIGATION_PIN || !GPIO_IS_VALID_OUTPUT_GPIO(IRRIGATION_PIN) ||
      !GPIO_IS_VALID_OUTPUT_GPIO(SPRAY_PIN)) {
    Serial.println("PUMP: invalid relay or rain pin configuration");
    return;
  }
  digitalWrite(IRRIGATION_PIN, LOW);
  digitalWrite(SPRAY_PIN, LOW);
  pinMode(IRRIGATION_PIN, OUTPUT);
  pinMode(SPRAY_PIN, OUTPUT);
  allOff();
  // A disconnected input is pulled to the same state as rain.
  pinMode(PUMP_RAIN_PIN, INPUT_PULLDOWN);
  esp_timer_create_args_t timerArgs = {};
  timerArgs.callback = monitorRelay;
  timerArgs.name = "pump-safety";
  if (esp_timer_create(&timerArgs, &stopTimer) != ESP_OK) return;
  timerArgs.name = "pump-rain";
  if (esp_timer_create(&timerArgs, &rainTimer) != ESP_OK ||
      esp_timer_start_periodic(rainTimer, 10000) != ESP_OK) return;
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  http.setReuse(true);
  http.setConnectTimeout(1500);
  http.setTimeout(1500);
#ifdef PTIT_PUMP_WOKWI
  WiFi.begin(PUMP_WIFI_SSID, PUMP_WIFI_PASSWORD, 6);
#else
  connection.setCACert(PUMP_ROOT_CA);
  connection.setHandshakeTimeout(2);
  WiFi.begin(PUMP_WIFI_SSID, PUMP_WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
#endif
  ready = true;
}

void loop() {
  delay(15);
  if (!ready) return;
  if (millis() - lastPoll < 1000) return;
  lastPoll = millis();
  const RunReport report = snapshot();
  JsonDocument reply;
  const bool connected = exchange(report, reply);
  const String command = reply["action"] | "";
  if (report.state == RelayState::running) {
    portENTER_CRITICAL(&relayLock);
    checkRelayLocked();
    if (run.state == RelayState::running && (!connected || command != "continue")) {
      finishLocked(RelayState::stopped, connected ? "SERVER_STOP" : "POLL_FAILED");
    }
    portEXIT_CRITICAL(&relayLock);
    return;
  }
  if (!connected) return;
  if (runId.length()) {
    if (command == "idle") {
      Serial.printf("OUTPUT OFF: %s, %lu ms%s%s\n", stateName(report.state),
        static_cast<unsigned long>(report.actualOnMs), report.reason ? " " : "",
        report.reason ? report.reason : "");
      runId = "";
      portENTER_CRITICAL(&relayLock);
      run = RunReport{};
      portEXIT_CRITICAL(&relayLock);
    }
    return;
  }
  if (command != "start") return;
  const String id = reply["id"] | "";
  const String mode = reply["mode"] | "";
  const int seconds = reply["seconds"] | 0;
  if (id.length() != 36 || seconds < 1 || seconds > 30 ||
      (mode != "irrigation" && mode != "spray")) return;
  runId = id;
  esp_timer_stop(stopTimer);
  const uint64_t duration = seconds * 1000000ULL;
  const bool armed = esp_timer_start_once(stopTimer, duration) == ESP_OK;
  portENTER_CRITICAL(&relayLock);
  allOff();
  run.spray = mode == "spray";
  const bool rain = run.spray && wet();
  if (rain || !armed || !esp_timer_is_active(stopTimer)) {
    run.state = RelayState::stopped;
    run.reason = rain ? "LOCAL_RAIN" : "TIMER_ERROR";
  } else {
    const int pin = run.spray ? SPRAY_PIN : IRRIGATION_PIN;
    gpio_set_level(static_cast<gpio_num_t>(pin), 1);
    run.startedUs = esp_timer_get_time();
    run.deadlineUs = run.startedUs + duration;
    run.state = RelayState::running;
  }
  const bool started = run.state == RelayState::running;
  portEXIT_CRITICAL(&relayLock);
  if (started) Serial.printf("OUTPUT ON: %s for %d seconds\n", mode.c_str(), seconds);
}
