#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <driver/gpio.h>
#include <esp_timer.h>
#include <time.h>
#include "pump_config.h"

static String runId;
static const char* runState = "idle";
static uint32_t lastPoll;
static esp_timer_handle_t stopTimer;
static bool ready;

static void allOff(void*) {
  gpio_set_level(static_cast<gpio_num_t>(IRRIGATION_PIN), 0);
  gpio_set_level(static_cast<gpio_num_t>(SPRAY_PIN), 0);
}

static void finishRun(const char* outcome) {
  esp_timer_stop(stopTimer);
  allOff(nullptr);
  runState = outcome;
}

static bool exchange(JsonDocument& reply) {
  if (WiFi.status() != WL_CONNECTED || time(nullptr) < 1700000000 || !*PUMP_ROOT_CA) return false;
  WiFiClientSecure client;
  client.setCACert(PUMP_ROOT_CA);
  client.setHandshakeTimeout(2);
  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(1500);
  const String url = String(PUMP_ORIGIN) + "/device/v1/station-001/pumps/poll";
  if (!http.begin(client, url)) return false;
  http.addHeader("Authorization", String("Bearer ") + PUMP_TOKEN);
  http.addHeader("Content-Type", "application/json");
  JsonDocument request;
  request["state"] = runState;
  if (runId.length()) request["id"] = runId;
  String body;
  serializeJson(request, body);
  const int code = http.POST(body);
  const bool parsed = code == 200 && !deserializeJson(reply, http.getString());
  http.end();
  return parsed;
}

void setup() {
  if (IRRIGATION_PIN == SPRAY_PIN) return;
  pinMode(IRRIGATION_PIN, OUTPUT);
  pinMode(SPRAY_PIN, OUTPUT);
  allOff(nullptr);
  esp_timer_create_args_t timerArgs = {};
  timerArgs.callback = allOff;
  timerArgs.name = "pump-safety";
  if (esp_timer_create(&timerArgs, &stopTimer) != ESP_OK) return;
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(PUMP_WIFI_SSID, PUMP_WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
  ready = true;
}

void loop() {
  delay(15);
  if (!ready) return;
  if (!strcmp(runState, "running") && !esp_timer_is_active(stopTimer)) finishRun("completed");
  if (millis() - lastPoll < 1000) return;
  lastPoll = millis();
  JsonDocument reply;
  if (!exchange(reply)) {
    if (!strcmp(runState, "running")) finishRun(esp_timer_is_active(stopTimer) ? "stopped" : "completed");
    return;
  }
  const String command = reply["action"] | "";
  if (!strcmp(runState, "running")) {
    if (!esp_timer_is_active(stopTimer)) finishRun("completed");
    else if (command != "continue") finishRun("stopped");
    return;
  }
  if (runId.length()) {
    if (command == "idle") { runId = ""; runState = "idle"; }
    return;
  }
  if (command != "start") return;
  const String id = reply["id"] | "";
  const String mode = reply["mode"] | "";
  const int seconds = reply["seconds"] | 0;
  if (id.length() != 36 || seconds < 1 || seconds > 30 ||
      (mode != "irrigation" && mode != "spray")) return;
  runId = id;
  allOff(nullptr);
  const int pin = mode == "irrigation" ? IRRIGATION_PIN : SPRAY_PIN;
  // Start the timer before energizing the output. It turns both channels off
  // even if the Wi-Fi/HTTP loop temporarily blocks.
  if (esp_timer_start_once(stopTimer, seconds * 1000000ULL) != ESP_OK) {
    finishRun("stopped");
    return;
  }
  digitalWrite(pin, HIGH);
  runState = "running";
}
