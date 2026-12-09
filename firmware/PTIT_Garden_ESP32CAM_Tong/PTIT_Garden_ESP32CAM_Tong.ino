// PTIT Garden - ESP32-CAM AI Thinker, bơm GPIO4 và đèn bẫy GPIO12.
// Arduino IDE: AI Thinker ESP32-CAM. Cài thư viện ArduinoJson 7 và DHT sensor library.
// Điền CLOUD_DEVICE_TOKEN từ sketch camera đang chạy trên máy nạp.
// Điền Wi-Fi và token trong bản sao riêng trước khi nạp. Không dùng khe microSD với cấu hình này.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <Preferences.h>
#include <WiFi.h>
#include <time.h>
#include <driver/rtc_io.h>
#include <esp_camera.h>
#include <esp_system.h>
#include <driver/gpio.h>
#include <esp_timer.h>

constexpr char CLOUD_WIFI_SSID[] = "";
constexpr char CLOUD_WIFI_PASSWORD[] = "";
constexpr char CLOUD_BASE_URL[] = "https://ptit-garden.hieunao96.workers.dev";
constexpr char PUMP_DEVICE_TOKEN[] = "";
constexpr char CLOUD_ROOT_CA[] = R"PEM(-----BEGIN CERTIFICATE-----
MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAwTzELMAkG
A1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2VhcmNoIEdyb3VwMRUw
EwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4WhcNMzUwNjA0MTEwNDM4WjBP
MQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJuZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3Jv
dXAxFTATBgNVBAMTDElTUkcgUm9vdCBYMTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoC
ggIBAK3oJHP0FDfzm54rVygch77ct984kIxuPOZXoHj3dcKi/vVqbvYATyjb3miGbESTtrFj
/RQSa78f0uoxmyF+0TM8ukj13Xnfs7j/EvEhmkvBioZxaUpmZmyPfjxwv60pIgbz5MDmgK7i
S4+3mX6UA5/TR5d8mUgjU+g4rk8Kb4Mu0UlXjIB0ttov0DiNewNwIRt18jA8+o+u3dpjq+sW
T8KOEUt+zwvo/7V3LvSye0rgTBIlDHCNAymg4VMk7BPZ7hm/ELNKjD+Jo2FR3qyHB5T0Y3Hs
LuJvW5iB4YlcNHlsdu87kGJ55tukmi8mxdAQ4Q7e2RCOFvu396j3x+UCB5iPNgiV5+I3lg02
dZ77DnKxHZu8A/lJBdiB3QW0KtZB6awBdpUKD9jf1b0SHzUvKBds0pjBqAlkd25HN7rOrFle
aJ1/ctaJxQZBKT5ZPt0m9STJEadao0xAH0ahmbWnOlFuhjuefXKnEgV4We0+UXgVCwOPjdAv
BbI+e0ocS3MFEvzG6uBQE3xDk3SzynTnjh8BCNAw1FtxNrQHusEwMFxIt4I7mKZ9YIqioymC
zLq9gwQbooMDQaHWBfEbwrbwqHyGO0aoSCqI3Haadr8faqU9GY/rOPNk3sgrDQoo//fb4hVC
1CLQJ13hef4Y53CIrU7m2Ys6xt0nUW7/vGT1M0NPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIB
BjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBR5tFnme7bl5AFzgAiIyBpY9umbbjANBgkq
hkiG9w0BAQsFAAOCAgEAVR9YqbyyqFDQDLHYGmkgJykIrGF1XIpu+ILlaS/V9lZLubhzEFnT
IZd+50xx+7LSYK05qAvqFyFWhfFQDlnrzuBZ6brJFe+GnY+EgPbk6ZGQ3BebYhtF8GaV0nxv
wuo77x/Py9auJ/GpsMiu/X1+mvoiBOv/2X/qkSsisRcOj/KKNFtY2PwByVS5uCbMiogziUwt
hDyC3+6WVwW6LLv3xLfHTjuCvjHIInNzktHCgKQ5ORAzI4JMPJ+GslWYHb4phowim57iaztX
OoJwTdwJx4nLCgdNbOhdjsnvzqvHu7UrTkXWStAmzOVyyghqpZXjFaH3pO3JLF+l+/+sKAIu
vtd7u+Nxe5AW0wdeRlN8NwdCjNPElpzVmbUq4JUagEiuTDkHzsxHpFKVK7q4+63SM1N95R1N
bdWhscdCb+ZAJzVcoyi3B43njTOQ5yOf+1CceWxG1bQVs5ZufpsMljq4Ui0/1lvh+wjChP4k
qKOJ2qxq4RgqsahDYVvTH9w7jXbyLeiNdd8XM2w9U/t7y0Ff/9yi0GE44Za4rF2LN9d11TPA
mRGunUHBcnWEvgJBQl9nJEiU0Zsnvgc/ubhPgXRR4Xq37Z0j4r7g1SgEEzwxA57demyPxgcY
xn/eR44/KJ4EBs+lVDR3veyJm+kXQ99b21/+jh5Xos1AnX5iItreGCc=
-----END CERTIFICATE-----)PEM";
constexpr char CLOUD_DEVICE_ID[] = "station-001";
constexpr char CLOUD_DEVICE_TOKEN[] = "";

constexpr int PUMP_RELAY_PIN = 4;
constexpr bool PUMP_RELAY_ACTIVE_HIGH = true;

#include <Arduino.h>
#include <HTTPClient.h>
#include <StreamString.h>
#include <WiFiClientSecure.h>
#include <cmath>
#include <cstring>
#include <time.h>

namespace cloud {
constexpr size_t MaxImageBytes = 512 * 1024;
constexpr time_t EarliestSyncedTime = 1704067200;  // 2024-01-01 UTC

inline bool connectionConfigured() {
  const char* station = CLOUD_DEVICE_ID;
  const char* url = CLOUD_BASE_URL;
  if (!CLOUD_WIFI_SSID[0] || strncmp(url, "https://", 8) != 0 || !url[8] ||
      strpbrk(url + 8, "/?#@ \t\r\n") ||
      strncmp(CLOUD_ROOT_CA, "-----BEGIN CERTIFICATE-----", 27) != 0) {
    return false;
  }
  constexpr char lowerAlnum[] = "abcdefghijklmnopqrstuvwxyz0123456789";
  constexpr char stationChars[] = "abcdefghijklmnopqrstuvwxyz0123456789-";
  return station[0] && strchr(lowerAlnum, station[0]) && strlen(station) <= 63 &&
         station[strspn(station, stationChars)] == '\0';
}

inline bool configuredToken(const char* token) {
  constexpr char chars[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
  return token[0] && token[strspn(token, chars)] == '\0';
}

inline bool configured() { return connectionConfigured() && configuredToken(CLOUD_DEVICE_TOKEN); }

inline bool validUuid(const String& id) {
  if (id.length() != 36) {
    return false;
  }
  for (size_t i = 0; i < 36; ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (id[i] != '-') {
        return false;
      }
    } else if (!isHexadecimalDigit(id[i])) {
      return false;
    }
  }
  return true;
}

inline void appendMeasurement(String& measurements, const char* name, const char* value) {
  if (measurements.length()) {
    measurements += ',';
  }
  measurements += '"';
  measurements += name;
  measurements += F("\":");
  measurements += value;
}

inline bool makeTelemetry(String& json, const String& id, time_t observedAt,
                          float temperature, float humidity, int light, int rain, int soil, int rssi) {
  char timestamp[21];
  struct tm utc;
  if (!validUuid(id) || observedAt < EarliestSyncedTime || !gmtime_r(&observedAt, &utc) ||
      strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &utc) != 20) {
    return false;
  }
  String measurements;
  if (!measurements.reserve(128) || !json.reserve(384)) {
    return false;
  }
  char value[16];
  if (std::isfinite(temperature) && temperature >= -40 && temperature <= 125) {
    snprintf(value, sizeof(value), "%.1f", temperature);
    appendMeasurement(measurements, "temperature_c", value);
  }
  if (std::isfinite(humidity) && humidity >= 0 && humidity <= 100) {
    snprintf(value, sizeof(value), "%.1f", humidity);
    appendMeasurement(measurements, "air_humidity_pct", value);
  }
  if (light == 0 || light == 1) {
    appendMeasurement(measurements, "light_do", light ? "1" : "0");
  }
  if (rain == 0 || rain == 1) {
    appendMeasurement(measurements, "rain_do", rain ? "1" : "0");
  }
  if (soil >= 0 && soil <= 4095) {
    snprintf(value, sizeof(value), "%d", soil);
    appendMeasurement(measurements, "soil_raw", value);
  }
  if (!measurements.length()) {
    return false;
  }

  json = F("{\"schema_version\":1,\"farm_id\":\"farm-demo\",\"device_id\":\"");
  json += CLOUD_DEVICE_ID;
  json += F("\",\"message_id\":\"");
  json += id;
  json += F("\",\"observed_at\":\"");
  json += timestamp;
  json += F("\",\"measurements\":{");
  json += measurements;
  json += '}';
  if (rain == 0 || rain == 1) json += F(",\"rain_do_active_low\":true");
  if (rssi >= -127 && rssi <= 0) {
    snprintf(value, sizeof(value), "%d", rssi);
    json += F(",\"rssi_dbm\":");
    json += value;
  }
  json += '}';
  return true;
}

class CameraResponse : public StreamString {
 public:
  static constexpr size_t MaxBytes = 128;

  size_t write(uint8_t value) override {
    return write(&value, 1);
  }

  size_t write(const uint8_t* data, size_t size) override {
    return size <= MaxBytes - length() ? StreamString::write(data, size) : 0;
  }
};

// All requests run in the main loop and use the same TLS connection to this Worker.
static WiFiClientSecure tls;
static HTTPClient http;

inline void disconnectTransport() {
  tls.stop();
}

inline int send(const char* method, const String& endpoint, const char* contentType,
                const uint8_t* body, size_t size, CameraResponse* reply = nullptr,
                const char* token = CLOUD_DEVICE_TOKEN, bool quick = false) {
  if (!connectionConfigured() || !configuredToken(token)) {
    return 400;
  }
  String url(CLOUD_BASE_URL);
  url += F("/device/v1/");
  url += CLOUD_DEVICE_ID;
  url += endpoint;

  tls.setCACert(CLOUD_ROOT_CA);
  tls.setHandshakeTimeout(5);
  if (!http.begin(tls, url)) {
    disconnectTransport();
    return HTTPC_ERROR_CONNECTION_REFUSED;
  }
  http.setReuse(true);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  http.setConnectTimeout(4000);
  http.setTimeout(quick ? 3500 : 7000);
  http.addHeader("Authorization", String(F("Bearer ")) + token);
  if (contentType) {
    http.addHeader("Content-Type", contentType);
  }
  // HTTPClient in ESP32 core 2.0.17 takes a mutable pointer but only writes its bytes to the socket.
  int status = http.sendRequest(method, const_cast<uint8_t*>(body), size);
  bool keep = status >= 200 && status < 300;
  if (reply && status == 200) {
    if (http.getSize() > static_cast<int>(CameraResponse::MaxBytes) ||
        http.writeToStream(reply) <= 0) {
      status = HTTPC_ERROR_STREAM_WRITE;
      keep = false;
    }
  } else if (keep && status != 204 && http.getSize() != 0) {
    CameraResponse discarded;
    // Consume small acknowledgements before reusing the socket. A large reply
    // closes the socket without changing a successful upload result.
    keep = http.getSize() <= static_cast<int>(CameraResponse::MaxBytes) &&
           http.writeToStream(&discarded) >= 0;
  }
  http.setReuse(keep);
  http.end();
  if (!keep) disconnectTransport();
  return status;
}

inline int sendTelemetry(const String& json, bool quick = false) {
  return send("POST", "/telemetry", "application/json", reinterpret_cast<const uint8_t*>(json.c_str()),
              json.length(), nullptr, CLOUD_DEVICE_TOKEN, quick);
}

inline int sendStartup(const String& id) {
  if (!validUuid(id)) return 400;
  String json;
  if (!json.reserve(64)) return -1;
  json = F("{\"boot_id\":\"");
  json += id;
  json += F("\"}");
  return send("POST", "/startup", "application/json",
              reinterpret_cast<const uint8_t*>(json.c_str()), json.length());
}

inline int sendImage(const String& id, const uint8_t* data, size_t size) {
  if (!data || size < 4 || !validUuid(id)) {
    return 400;
  }
  if (size > MaxImageBytes) {
    return 413;
  }
  return send("PUT", String(F("/images/")) + id, "image/jpeg", data, size);
}

inline int nextCapture(String& id) {
  CameraResponse reply;
  const int status = send("GET", "/camera/next", nullptr, nullptr, 0, &reply);
  if (status != 200) {
    return status;
  }
  // The Worker replies with compact JSON and the UUID in its first field.
  constexpr char prefix[] = "{\"id\":\"";
  constexpr size_t idStart = sizeof(prefix) - 1;
  constexpr size_t idEnd = idStart + 36;
  if (!reply.startsWith(prefix) || reply.length() < idEnd + 2 || reply[idEnd] != '"' ||
      (reply[idEnd + 1] != '}' && reply[idEnd + 1] != ',') || !reply.endsWith("}")) {
    return HTTPC_ERROR_ENCODING;
  }
  id = reply.substring(idStart, idEnd);
  return validUuid(id) ? 200 : HTTPC_ERROR_ENCODING;
}

struct LedSchedule {
  uint32_t revision = 0;
  uint16_t on = 0;
  uint16_t off = 0;
  uint8_t enabled = 0;

  bool valid() const { return enabled <= 1 && on < 1440 && off < 1440 && on != off; }

  bool operator==(const LedSchedule& other) const {
    return revision == other.revision && on == other.on && off == other.off && enabled == other.enabled;
  }
};

struct LedCommand {
  uint32_t revision = 0;
  uint32_t changedAt = 0;
  bool on = false;
  LedSchedule schedule;
};

inline int getLed(LedCommand& command) {
  CameraResponse reply;
  const int status = send("GET", "/led?schedule=2", nullptr, nullptr, 0, &reply);
  if (status != 200) return status;

  JsonDocument data;
  if (deserializeJson(data, reply.c_str())) return HTTPC_ERROR_ENCODING;
  const JsonObjectConst schedule = data["schedule"].as<JsonObjectConst>();
  if (!data["revision"].is<uint32_t>() || !data["at"].is<uint32_t>() ||
      !data["on"].is<uint8_t>() || !schedule["revision"].is<uint32_t>() ||
      !schedule["on_min"].is<uint16_t>() || !schedule["off_min"].is<uint16_t>() ||
      !schedule["enabled"].is<uint8_t>()) return HTTPC_ERROR_ENCODING;

  const uint8_t on = data["on"];
  const LedSchedule parsed = {schedule["revision"], schedule["on_min"], schedule["off_min"], schedule["enabled"]};
  if (data["revision"].as<uint32_t>() > 2147483647UL || on > 1 || !parsed.valid()) {
    return HTTPC_ERROR_ENCODING;
  }
  command = {data["revision"], data["at"], on == 1, parsed};
  return 200;
}

inline int confirmLed(const LedCommand& command, bool confirmSchedule) {
  char json[88];
  const auto revision = static_cast<unsigned long>(command.revision);
  const unsigned on = command.on ? 1U : 0U;
  if (confirmSchedule) {
    snprintf(json, sizeof(json), "{\"revision\":%lu,\"on\":%u,\"schedule_revision\":%lu}",
             revision, on, static_cast<unsigned long>(command.schedule.revision));
  } else {
    snprintf(json, sizeof(json), "{\"revision\":%lu,\"on\":%u}", revision, on);
  }
  return send("POST", "/led", "application/json", reinterpret_cast<const uint8_t*>(json), strlen(json));
}

inline int failCapture(const String& id, const char* error) {
  if (!validUuid(id)) {
    return 400;
  }
  const String json = String(F("{\"error\":\"")) + error + F("\"}");
  return send("POST", String(F("/camera/")) + id + F("/fail"), "application/json",
              reinterpret_cast<const uint8_t*>(json.c_str()), json.length());
}

inline bool retryable(int status) {
  return status <= 0 || status == 408 || status == 429 || (status >= 500 && status <= 599);
}
}  // namespace cloud

// Wiring from the updated ESP32-CAM sketch. Do not use the SD card on these pins.
constexpr int DHT_PIN = 13, LIGHT_PIN = 15, RAIN_PIN = 14, SOIL_PIN = 2;
constexpr int TRAP_LED_PIN = 12, CAMERA_PWDN = 32;
// Keep GPIO12 low at reset. Use an active-high driver for a powered lamp.
constexpr bool TRAP_LED_ACTIVE_HIGH = true;
constexpr int DARK_LEVEL = 1, WET_LEVEL = 0;
constexpr uint32_t SENSOR_INTERVAL_MS = 10000, SOIL_INTERVAL_MS = 60000;
constexpr uint32_t WIFI_RETRY_MS = 15000, LIGHT_DEBOUNCE_MS = 300;
constexpr uint32_t PHOTO_DELAY_MS = 3000, PHOTO_MAX_AGE_MS = 300000;
constexpr uint32_t CAMERA_POLL_MS = 5000, CAMERA_POLL_RETRY_MS = 15000;
constexpr uint32_t MANUAL_PHOTO_MAX_AGE_MS = 60000;
constexpr uint8_t MAX_SEND_ATTEMPTS = 5;
constexpr time_t MIN_VALID_TIME = 1704067200;

DHT dht(DHT_PIN, DHT11);
bool cloudEnabled = false;
bool wifiWasConnected = false;
bool networkEnabled = false;
int soilRaw = -1;
uint32_t lastSensorRead = 0, lastSoilRead = 0, lastWiFiAttempt = 0;

portMUX_TYPE trapLock = portMUX_INITIALIZER_UNLOCKED;
bool capturePending = false, captureInProgress = false;
uint32_t captureDueAt = 0;

String latestTelemetry, pendingTelemetry;
String startupId;
bool startupDone = false;
uint8_t startupAttempts = 0;
uint32_t startupDueAt = 0;
uint8_t telemetryAttempts = 0;
uint32_t telemetryDueAt = 0;

struct PendingPhoto {
  String id;
  uint8_t* jpeg = nullptr;
  bool manual = false;
  size_t size = 0;
  uint8_t attempts = 0;
  uint32_t createdAt = 0;
  uint32_t dueAt = 0;
};

struct ManualCapture {
  String id;
  bool pending = false;
  uint32_t seenAt = 0;
  const char* failure = nullptr;
  uint8_t failureAttempts = 0;
  uint32_t failureDueAt = 0;
};

PendingPhoto photo;
ManualCapture manual;
uint32_t cameraPollDueAt = 0;
uint32_t ledPollDueAt = 0, ledConfirmDueAt = 0;
bool ledOn = false, ledCommandSeen = false, ledScheduleSaved = false, ledScheduleAcknowledged = false;
cloud::LedCommand ledCommand;
cloud::LedSchedule ledSchedule;
Preferences ledPrefs;
bool ledPrefsReady = false;
constexpr char LED_STORAGE_KEY[] = "daily-v1";

void restoreLedSchedule() {
  ledPrefsReady = ledPrefs.begin("trap-led");
  if (ledPrefsReady && ledPrefs.getBytesLength(LED_STORAGE_KEY) == sizeof(ledSchedule)) {
    ledScheduleSaved = ledPrefs.getBytes(LED_STORAGE_KEY, &ledSchedule, sizeof(ledSchedule)) == sizeof(ledSchedule)
      && ledSchedule.valid();
    if (!ledScheduleSaved) ledSchedule = {};
  }
}

void storeLedSchedule(const cloud::LedSchedule& next) {
  if (ledScheduleSaved && next == ledSchedule) return;
  if (!ledPrefsReady) ledPrefsReady = ledPrefs.begin("trap-led");
  if (!ledPrefsReady || ledPrefs.putBytes(LED_STORAGE_KEY, &next, sizeof(next)) != sizeof(next)) {
    Serial.println("LED GPIO12: unable to save schedule");
    return;
  }
  ledSchedule = next;
  ledScheduleSaved = true;
  ledScheduleAcknowledged = false;
  Serial.printf("LED GPIO12: schedule saved, revision %lu, %s\n",
                static_cast<unsigned long>(next.revision), next.enabled ? "enabled" : "disabled");
}

bool trapLedState(time_t now, const cloud::LedSchedule& schedule, bool requested, uint32_t changedAt) {
  if (!schedule.enabled) return requested;
  if (now < MIN_VALID_TIME) return false;
  const int64_t minute = now / 60;
  const int localMinute = static_cast<int>((minute + 420) % 1440);
  const int sinceOn = (localMinute - schedule.on + 1440) % 1440;
  const int sinceOff = (localMinute - schedule.off + 1440) % 1440;
  const int64_t edge = (minute - min(sinceOn, sinceOff)) * 60;
  return edge > changedAt ? sinceOn < sinceOff : requested;
}

void applyTrapLed(time_t now) {
  const bool on = trapLedState(now, ledSchedule, ledCommand.on, ledCommand.changedAt);
  if (on == ledOn) return;
  ledOn = on;
  digitalWrite(TRAP_LED_PIN, on == TRAP_LED_ACTIVE_HIGH ? HIGH : LOW);
  Serial.printf("LED GPIO12 %s\n", on ? "ON" : "OFF");
}

void pollRemoteLed() {
  if (static_cast<int32_t>(millis() - ledPollDueAt) < 0) return;
  cloud::LedCommand next;
  const int status = cloud::getLed(next);
  ledPollDueAt = millis() + (status == 200 ? 5000 : 15000);
  if (status != 200) return;

  const bool changed = !ledCommandSeen || next.revision != ledCommand.revision;
  ledCommand = next;
  ledCommandSeen = true;
  storeLedSchedule(next.schedule);
  applyTrapLed(time(nullptr));

  const bool confirmSchedule = ledScheduleSaved && next.schedule == ledSchedule && !ledScheduleAcknowledged;
  if (ledOn == next.on && (changed || confirmSchedule || static_cast<int32_t>(millis() - ledConfirmDueAt) >= 0)) {
    const int ack = cloud::confirmLed(next, confirmSchedule);
    if (ack == 200 && confirmSchedule) ledScheduleAcknowledged = true;
    ledConfirmDueAt = millis() + (ack == 200 ? 20000 : 5000);
    Serial.printf("LED GPIO12 %s, confirm HTTP %d\n", ledOn ? "ON" : "OFF", ack);
  }
}

String newId() {
  char id[37];
  uint32_t a = esp_random(), b = esp_random(), c = esp_random(), d = esp_random();
  snprintf(id, sizeof(id), "%08lx-%04lx-%04lx-%04lx-%04lx%08lx",
    static_cast<unsigned long>(a), static_cast<unsigned long>(b >> 16),
    static_cast<unsigned long>((b & 0x0fff) | 0x4000),
    static_cast<unsigned long>((c >> 16 & 0x3fff) | 0x8000),
    static_cast<unsigned long>(c & 0xffff), static_cast<unsigned long>(d));
  return String(id);
}

bool isDark() {
  return digitalRead(LIGHT_PIN) == DARK_LEVEL;
}

bool isWet() {
  return digitalRead(RAIN_PIN) == WET_LEVEL;
}

void trapTask(void*) {
  bool candidateDark = isDark(), stableDark = candidateDark;
  uint32_t candidateSince = millis();
  bool armed = false;
  for (;;) {
    uint32_t now = millis();
    bool rawDark = isDark(), wet = isWet();
    if (rawDark != candidateDark) {
      candidateDark = rawDark;
      candidateSince = now;
    }
    bool stable = now - candidateSince >= LIGHT_DEBOUNCE_MS;
    bool becameDark = stable && !stableDark && candidateDark;
    if (stable) {
      stableDark = candidateDark;
    }

    portENTER_CRITICAL(&trapLock);
    if (captureInProgress) {
      armed = false;
    } else if (stable && !stableDark) {
      // Startup in darkness is deliberately unarmed until light is observed.
      armed = true;
      capturePending = false;
    } else if (becameDark) {
      capturePending = armed && !wet;
      captureDueAt = now + PHOTO_DELAY_MS;
      armed = false;
    }
    if (wet) {
      capturePending = false;
    }
    portEXIT_CRITICAL(&trapLock);

    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

void readSoil() {
  // GPIO2 uses ADC2, so the Wi-Fi driver must be stopped before sampling.
  lastSoilRead = millis();
  cloud::disconnectTransport();
  if (!WiFi.mode(WIFI_OFF)) {
    soilRaw = -1;
    Serial.println("Soil reading skipped because Wi-Fi could not stop.");
    return;
  }
  wifiWasConnected = false;
  delay(30);
  analogRead(SOIL_PIN);
  uint32_t sum = 0;
  for (int i = 0; i < 16; ++i) {
    sum += analogRead(SOIL_PIN);
    delay(2);
  }
  soilRaw = sum / 16;
}

void startWiFi(int32_t channel = 0, const uint8_t* bssid = nullptr) {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(CLOUD_WIFI_SSID, CLOUD_WIFI_PASSWORD, channel, bssid);
  lastWiFiAttempt = millis();
}

bool maintainWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!wifiWasConnected) {
      configTime(0, 0, "time.google.com", "pool.ntp.org");
      Serial.println("Wi-Fi connected, syncing UTC.");
    }
    wifiWasConnected = true;
    return true;
  }
  if (wifiWasConnected) cloud::disconnectTransport();
  wifiWasConnected = false;
  if (millis() - lastWiFiAttempt >= WIFI_RETRY_MS) {
    startWiFi();
  }
  return false;
}

void sampleSensors(time_t observedAt) {
  float temperature = dht.readTemperature(), humidity = dht.readHumidity();
  int light = digitalRead(LIGHT_PIN), rain = digitalRead(RAIN_PIN);
  Serial.printf("T=%.1f C | RH=%.1f %% | light=%d | rain=%d | soil=%d\n",
    temperature, humidity, light, rain, soilRaw);
  if (cloudEnabled && observedAt >= MIN_VALID_TIME) {
    int rssi = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : -128;
    String sample;
    if (cloud::makeTelemetry(sample, newId(), observedAt, temperature, humidity, light, rain, soilRaw, rssi)) {
      latestTelemetry = std::move(sample);
    }
  }
}

uint32_t retryDelay(uint8_t attempts) {
  return 1000UL << attempts;
}

void sendStartupNotification() {
  if (startupDone || static_cast<int32_t>(millis() - startupDueAt) < 0) return;
  // Keep this UUID for the entire boot, including Wi-Fi reconnects and retries.
  const int status = cloud::sendStartup(startupId);
  Serial.printf("Startup HTTPS: %d\n", status);
  startupDone = status == 200 || status == 201 || !cloud::retryable(status);
  if (startupAttempts < 6) ++startupAttempts;
  startupDueAt = millis() + retryDelay(startupAttempts);
}

void sendPendingTelemetry(bool quick = false) {
  uint32_t now = millis();
  if (pendingTelemetry.isEmpty()) {
    if (latestTelemetry.isEmpty()) {
      return;
    }
    pendingTelemetry = std::move(latestTelemetry);
    telemetryAttempts = 0;
    telemetryDueAt = now;
  }
  if (static_cast<int32_t>(now - telemetryDueAt) < 0) {
    return;
  }
  int status = cloud::sendTelemetry(pendingTelemetry, quick);
  Serial.printf("Telemetry HTTPS: %d\n", status);
  ++telemetryAttempts;
  if (status == 200 || !cloud::retryable(status) || telemetryAttempts >= MAX_SEND_ATTEMPTS) {
    pendingTelemetry = "";
  } else {
    telemetryDueAt = millis() + retryDelay(telemetryAttempts);
  }
}

bool startCamera() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = 5;
  config.pin_d1 = 18;
  config.pin_d2 = 19;
  config.pin_d3 = 21;
  config.pin_d4 = 36;
  config.pin_d5 = 39;
  config.pin_d6 = 34;
  config.pin_d7 = 35;
  config.pin_xclk = 0;
  config.pin_pclk = 22;
  config.pin_vsync = 25;
  config.pin_href = 23;
  config.pin_sccb_sda = 26;
  config.pin_sccb_scl = 27;
  config.pin_pwdn = CAMERA_PWDN;
  config.pin_reset = -1;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.fb_count = 1;
  config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  bool psram = psramFound();
  config.frame_size = psram ? FRAMESIZE_VGA : FRAMESIZE_QVGA;
  config.jpeg_quality = 12;
  config.fb_location = psram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  esp_err_t error = esp_camera_init(&config);
  if (error != ESP_OK) {
    Serial.printf("Camera init failed: 0x%x\n", static_cast<unsigned int>(error));
  }
  return error == ESP_OK;
}

bool canCapture(bool requested) {
  return !isWet() && (requested || isDark());
}

const char* queuePhoto(const String* requestId = nullptr) {
  const bool requested = requestId != nullptr;
  if (isWet()) {
    return "rain";
  }
  if ((!requested && !isDark()) || !startCamera()) {
    pinMode(CAMERA_PWDN, OUTPUT);
    digitalWrite(CAMERA_PWDN, HIGH);
    return "camera";
  }
  delay(300);
  for (int i = 0; i < 4 && canCapture(requested); ++i) {
    camera_fb_t* warmup = esp_camera_fb_get();
    if (warmup) {
      esp_camera_fb_return(warmup);
    }
    delay(100);
  }
  camera_fb_t* frame = canCapture(requested) ? esp_camera_fb_get() : nullptr;
  bool valid = frame && frame->format == PIXFORMAT_JPEG && frame->len >= 6
    && frame->len <= cloud::MaxImageBytes && frame->buf[0] == 0xff && frame->buf[1] == 0xd8
    && frame->buf[2] == 0xff && frame->buf[frame->len - 2] == 0xff && frame->buf[frame->len - 1] == 0xd9;
  if (valid && canCapture(requested)) {
    photo.jpeg = static_cast<uint8_t*>(psramFound() ? ps_malloc(frame->len) : malloc(frame->len));
    if (photo.jpeg) {
      memcpy(photo.jpeg, frame->buf, frame->len);
      photo.id = requested ? *requestId : newId();
      photo.manual = requested;
      photo.size = frame->len;
      photo.attempts = 0;
      photo.createdAt = photo.dueAt = millis();
      Serial.printf("JPEG queued: %u bytes\n", static_cast<unsigned int>(photo.size));
    } else {
      Serial.println("JPEG buffer allocation failed.");
    }
  } else {
    Serial.println("JPEG unavailable or capture conditions changed.");
  }
  if (frame) {
    esp_camera_fb_return(frame);
  }
  esp_camera_deinit();
  pinMode(CAMERA_PWDN, OUTPUT);
  digitalWrite(CAMERA_PWDN, HIGH);
  return photo.jpeg ? nullptr : isWet() ? "rain" : "camera";
}

void scheduleManualFailure(const char* reason) {
  manual.failure = reason;
  manual.failureAttempts = 0;
  manual.failureDueAt = millis();
}

void sendManualFailure() {
  if (!manual.failure || static_cast<int32_t>(millis() - manual.failureDueAt) < 0) {
    return;
  }
  int status = cloud::failCapture(manual.id, manual.failure);
  Serial.printf("Capture failure HTTPS: %d (%s)\n", status, manual.failure);
  ++manual.failureAttempts;
  if (!cloud::retryable(status) || manual.failureAttempts >= MAX_SEND_ATTEMPTS) {
    manual.failure = nullptr;
  } else {
    manual.failureDueAt = millis() + retryDelay(manual.failureAttempts);
  }
}

void pollManualCapture() {
  if (photo.manual || static_cast<int32_t>(millis() - cameraPollDueAt) < 0) {
    return;
  }
  String id;
  const int status = cloud::nextCapture(id);
  const uint32_t now = millis();
  cameraPollDueAt = now + (status == 200 || status == 204 ? CAMERA_POLL_MS : CAMERA_POLL_RETRY_MS);
  if (status == 204) {
    manual.pending = false;
    return;
  }
  if (status != 200) {
    Serial.printf("Capture poll HTTPS: %d\n", status);
    return;
  }
  if (id != manual.id) {
    manual = ManualCapture{};
    manual.id = std::move(id);
    manual.pending = true;
    Serial.println("Manual capture requested.");
  }
  if (manual.pending) {
    manual.seenAt = now;
  }
}

void processCapture() {
  if (photo.jpeg) {
    return;
  }
  uint32_t now = millis();
  if (manual.pending && now - manual.seenAt < 2 * CAMERA_POLL_MS) {
    manual.pending = false;
    if (const char* reason = queuePhoto(&manual.id)) {
      scheduleManualFailure(reason);
    }
    return;
  }
  portENTER_CRITICAL(&trapLock);
  bool due = capturePending && static_cast<int32_t>(now - captureDueAt) >= 0;
  if (due) {
    capturePending = false;
    captureInProgress = true;
  }
  portEXIT_CRITICAL(&trapLock);
  if (due) {
    queuePhoto();
    portENTER_CRITICAL(&trapLock);
    captureInProgress = false;
    portEXIT_CRITICAL(&trapLock);
  }
}

void clearPhoto() {
  free(photo.jpeg);
  photo = PendingPhoto{};
}

void sendPendingPhoto(bool connected) {
  if (!photo.jpeg) {
    return;
  }
  uint32_t now = millis();
  const uint32_t maxAge = photo.manual ? MANUAL_PHOTO_MAX_AGE_MS : PHOTO_MAX_AGE_MS;
  if (now - photo.createdAt >= maxAge) {
    Serial.println("JPEG expired before delivery.");
    if (photo.manual) {
      scheduleManualFailure("upload");
    }
    clearPhoto();
  } else if (connected && static_cast<int32_t>(now - photo.dueAt) >= 0) {
    int status = cloud::sendImage(photo.id, photo.jpeg, photo.size);
    Serial.printf("JPEG HTTPS: %d\n", status);
    ++photo.attempts;
    if (status == 201 || !cloud::retryable(status) || photo.attempts >= MAX_SEND_ATTEMPTS) {
      if (photo.manual && status != 201) {
        scheduleManualFailure("upload");
      }
      clearPhoto();
    } else {
      photo.dueAt = millis() + retryDelay(photo.attempts);
    }
  }
}

namespace pump {
constexpr uint32_t PollIntervalMs = 1000;
constexpr uint64_t TimerIntervalUs = 10000;
constexpr int64_t ReportPriorityUs = 6000000;

enum class State { idle, running, completed, stopped };
struct Run {
  State state = State::idle;
  bool spray = false;
  int64_t startedUs = 0;
  int64_t deadlineUs = 0;
  int64_t finishedUs = 0;
  uint32_t actualOnMs = 0;
  const char* reason = nullptr;
};

static Run run;
static String runId;
static portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
static esp_timer_handle_t timer;
static bool enabled;
static uint32_t lastPoll;
static State lastReportedState = State::idle;
static bool idleConfirmed;
static uint32_t idleConfirmedAt;
static int previousStatus;
static uint32_t lastLog;

void writeRelay(bool on) {
  gpio_set_level(static_cast<gpio_num_t>(PUMP_RELAY_PIN), on == PUMP_RELAY_ACTIVE_HIGH);
}

void finishLocked(State state, const char* reason) {
  writeRelay(false);
  run.finishedUs = esp_timer_get_time();
  const auto elapsed = run.finishedUs - run.startedUs;
  run.actualOnMs = static_cast<uint32_t>((elapsed + 500) / 1000);
  run.state = state;
  run.reason = reason;
}

void checkLocked() {
  if (run.state != State::running) return;
  if (esp_timer_get_time() >= run.deadlineUs) {
    finishLocked(State::completed, nullptr);
  } else if (run.spray && gpio_get_level(static_cast<gpio_num_t>(RAIN_PIN)) == WET_LEVEL) {
    finishLocked(State::stopped, "LOCAL_RAIN");
  }
}

void monitor(void*) {
  portENTER_CRITICAL(&lock);
  checkLocked();
  portEXIT_CRITICAL(&lock);
}

Run current() {
  portENTER_CRITICAL(&lock);
  Run status = run;
  if (status.state == State::running) {
    const auto measuredUs = min(esp_timer_get_time(), status.deadlineUs) - status.startedUs;
    status.actualOnMs = static_cast<uint32_t>(measuredUs / 1000);
  }
  portEXIT_CRITICAL(&lock);
  return status;
}

bool active() { return current().state == State::running; }

bool prioritizeReport() {
  const Run status = current();
  return !runId.isEmpty() &&
    (status.state == State::completed || status.state == State::stopped) &&
    esp_timer_get_time() - status.finishedUs < ReportPriorityUs;
}

bool canPauseForSoil() {
  // Sample ADC2 only just after the server confirms there is no command to run.
  return !enabled || (idleConfirmed && runId.isEmpty() &&
                      millis() - idleConfirmedAt < PollIntervalMs);
}

void connectionLost(const char* reason) {
  portENTER_CRITICAL(&lock);
  checkLocked();
  if (run.state == State::running) finishLocked(State::stopped, reason);
  portEXIT_CRITICAL(&lock);
}

void begin() {
  digitalWrite(PUMP_RELAY_PIN, PUMP_RELAY_ACTIVE_HIGH ? LOW : HIGH);
  pinMode(PUMP_RELAY_PIN, OUTPUT);
  writeRelay(false);
  if (!cloud::configuredToken(PUMP_DEVICE_TOKEN)) {
    Serial.println("PUMP: set PUMP_DEVICE_TOKEN");
    return;
  }
  esp_timer_create_args_t args = {};
  args.callback = monitor;
  args.name = "pump-safety";
  if (esp_timer_create(&args, &timer) != ESP_OK ||
      esp_timer_start_periodic(timer, TimerIntervalUs) != ESP_OK) {
    Serial.println("PUMP: TIMER_ERROR, relay kept off");
    return;
  }
  enabled = true;
  Serial.println("PTIT CAM + PUMP v7: relay GPIO4, rain 1=dry 0=wet, trap LED GPIO12");
}

const char* stateName(State state) {
  switch (state) {
    case State::running: return "running";
    case State::completed: return "completed";
    case State::stopped: return "stopped";
    default: return "idle";
  }
}

void poll() {
  if (!enabled) return;
  const auto report = current();
  const uint32_t now = millis();
  // Send state changes immediately, but rate-limit retries of the same state.
  if (report.state == lastReportedState && now - lastPoll < PollIntervalMs) return;
  lastPoll = now;
  lastReportedState = report.state;
  idleConfirmed = false;

  JsonDocument request;
  request["state"] = stateName(report.state);
  if (!runId.isEmpty()) request["id"] = runId;
  if (report.state == State::running) request["elapsed_on_ms"] = report.actualOnMs;
  if (report.state == State::completed || report.state == State::stopped) {
    request["actual_on_ms"] = report.actualOnMs;
    if (report.reason) request["reason_code"] = report.reason;
  }
  String body;
  serializeJson(request, body);
  cloud::CameraResponse response;
  const int status = cloud::send("POST", "/pumps/poll", "application/json",
    reinterpret_cast<const uint8_t*>(body.c_str()), body.length(), &response, PUMP_DEVICE_TOKEN, true);
  if (status != previousStatus || millis() - lastLog >= 5000) {
    Serial.printf("PUMP /pumps/poll HTTP: %d", status);
    if (status < 0) {
      Serial.print(" - ");
      Serial.print(HTTPClient::errorToString(status));
    }
    Serial.println();
    previousStatus = status;
    lastLog = millis();
  }
  JsonDocument reply;
  if (status != 200 || deserializeJson(reply, response.c_str()) || !reply["action"].is<const char*>()) {
    connectionLost("POLL_FAILED");
    if (status == 200) Serial.println("PUMP: invalid reply");
    return;
  }
  const char* action = reply["action"];
  if (report.state == State::running) {
    if (strcmp(action, "continue") != 0) connectionLost("SERVER_STOP");
    return;
  }
  if (!runId.isEmpty()) {
    if (strcmp(action, "idle") != 0) return;
    Serial.printf("OUTPUT OFF GPIO4: %s, %lu ms%s%s\n",
      stateName(report.state), static_cast<unsigned long>(report.actualOnMs),
      report.reason ? " " : "", report.reason ? report.reason : "");
    runId = "";
    portENTER_CRITICAL(&lock);
    run = Run{};
    portEXIT_CRITICAL(&lock);
    return;
  }
  if (strcmp(action, "idle") == 0) {
    idleConfirmed = true;
    idleConfirmedAt = millis();
    return;
  }
  if (strcmp(action, "start") != 0) return;
  const String id = reply["id"] | "";
  const char* mode = reply["mode"] | "";
  const int seconds = reply["seconds"] | 0;
  const bool spray = strcmp(mode, "spray") == 0;
  if (!cloud::validUuid(id) || seconds < 1 || seconds > 30 ||
      (!spray && strcmp(mode, "irrigation") != 0)) {
    Serial.println("PUMP: invalid start command");
    return;
  }
  runId = id;
  const bool monitored = esp_timer_is_active(timer);
  const char* blocked = nullptr;
  portENTER_CRITICAL(&lock);
  if (!monitored) blocked = "TIMER_ERROR";
  else if (spray && gpio_get_level(static_cast<gpio_num_t>(RAIN_PIN)) == WET_LEVEL) blocked = "LOCAL_RAIN";
  run.spray = spray;
  if (blocked) {
    run.state = State::stopped;
    run.finishedUs = esp_timer_get_time();
    run.reason = blocked;
  } else {
    run.startedUs = esp_timer_get_time();
    run.deadlineUs = run.startedUs + seconds * 1000000LL;
    run.state = State::running;
    writeRelay(true);
  }
  portEXIT_CRITICAL(&lock);
  if (blocked) Serial.printf("OUTPUT OFF GPIO4: %s, 0 ms\n", blocked);
  else Serial.printf("OUTPUT ON GPIO4: %s, tối đa %d s\n", mode, seconds);
}
}  // namespace pump

void setup() {
  Serial.begin(115200);
  const auto resetReason = esp_reset_reason();
  Serial.printf("ESP32 reset reason: %d%s\n", static_cast<int>(resetReason),
                resetReason == ESP_RST_BROWNOUT ? " (brownout)" : "");
  rtc_gpio_hold_dis(GPIO_NUM_12);
  rtc_gpio_deinit(GPIO_NUM_12);
  pinMode(TRAP_LED_PIN, OUTPUT);
  digitalWrite(TRAP_LED_PIN, TRAP_LED_ACTIVE_HIGH ? LOW : HIGH);
  restoreLedSchedule();
  WiFi.persistent(false);
  rtc_gpio_hold_dis(GPIO_NUM_32);
  rtc_gpio_deinit(GPIO_NUM_32);
  rtc_gpio_hold_dis(GPIO_NUM_4);
  rtc_gpio_deinit(GPIO_NUM_4);
  rtc_gpio_hold_dis(GPIO_NUM_33);
  rtc_gpio_deinit(GPIO_NUM_33);
  gpio_set_level(GPIO_NUM_33, 1);
  gpio_set_direction(GPIO_NUM_33, GPIO_MODE_OUTPUT);
  pump::begin();
  pinMode(CAMERA_PWDN, OUTPUT);
  digitalWrite(CAMERA_PWDN, HIGH);
  pinMode(LIGHT_PIN, INPUT);
  pinMode(RAIN_PIN, INPUT_PULLDOWN);
  pinMode(SOIL_PIN, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(SOIL_PIN, ADC_11db);
  dht.begin();
  delay(2000);
  if (xTaskCreate(trapTask, "trap_control", 3072, nullptr, 1, nullptr) != pdPASS) {
    Serial.println("Unable to start trap task.");
    for (;;) {
      delay(1000);
    }
  }
  readSoil();
  cloudEnabled = cloud::configured();
  networkEnabled = cloud::connectionConfigured() &&
                   (cloudEnabled || cloud::configuredToken(PUMP_DEVICE_TOKEN));
  if (networkEnabled) {
    if (cloudEnabled) startupId = newId();
    else Serial.println("CAMERA: set CLOUD_DEVICE_TOKEN; pump can be tested separately");
    startWiFi();
    cameraPollDueAt = millis();
  } else {
    Serial.println("Cloud configuration missing. Sensors are available on Serial.");
  }
  lastSensorRead = millis() - SENSOR_INTERVAL_MS;
}

void loop() {
  applyTrapLed(time(nullptr));
  bool wifi = networkEnabled && maintainWiFi();
  time_t now = time(nullptr);
  bool ready = wifi && now >= MIN_VALID_TIME;
  if (ready) pump::poll();
  else pump::connectionLost("POLL_FAILED");

  portENTER_CRITICAL(&trapLock);
  bool photoDue = capturePending;
  portEXIT_CRITICAL(&trapLock);
  if ((!networkEnabled || (ready && pump::canPauseForSoil())) &&
      (!cloudEnabled || !photoDue) && millis() - lastSoilRead >= SOIL_INTERVAL_MS) {
    uint8_t bssid[6];
    const uint8_t* currentBssid = ready ? WiFi.BSSID() : nullptr;
    const bool haveAccessPoint = currentBssid != nullptr;
    const int32_t channel = haveAccessPoint ? WiFi.channel() : 0;
    if (haveAccessPoint) memcpy(bssid, currentBssid, sizeof(bssid));
    readSoil();
    if (networkEnabled) {
      // Try the current access point first. maintainWiFi() falls back to a full scan.
      startWiFi(channel, haveAccessPoint ? bssid : nullptr);
      delay(10);
      return;
    }
  }

  if (millis() - lastSensorRead >= SENSOR_INTERVAL_MS) {
    lastSensorRead = millis();
    sampleSensors(now);
  }
  if (ready && cloudEnabled) {
    if (pump::prioritizeReport()) {
      delay(10);
      return;
    }
    if (!pump::active()) {
      static void (*const tasks[])() = {
        sendStartupNotification, pollRemoteLed, sendManualFailure,
        pollManualCapture, processCapture
      };
      for (auto task : tasks) {
        task();
        pump::poll();
        if (pump::active() || pump::prioritizeReport()) break;
      }
    }
    if (!pump::prioritizeReport()) sendPendingTelemetry(pump::active());
    pump::poll();
    if (!pump::active() && !pump::prioritizeReport()) sendPendingPhoto(true);
  } else {
    sendPendingPhoto(false);
  }
  delay(10);
}
