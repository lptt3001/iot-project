#pragma once

constexpr char PUMP_WIFI_SSID[] = "your-wifi";
constexpr char PUMP_WIFI_PASSWORD[] = "your-wifi-password";
constexpr char PUMP_ORIGIN[] = "https://your-worker.example";
constexpr char PUMP_TOKEN[] = "replace-with-worker-pump-device-token";
// Paste the trusted root CA PEM for the HTTPS endpoint.
constexpr char PUMP_ROOT_CA[] = "";

// ESP32 DevKit with one active-high relay for both modes.
constexpr int PUMP_RELAY_PIN = 4;
constexpr int IRRIGATION_PIN = PUMP_RELAY_PIN;
constexpr int SPRAY_PIN = PUMP_RELAY_PIN;
#define PUMP_RAIN_PIN 14
