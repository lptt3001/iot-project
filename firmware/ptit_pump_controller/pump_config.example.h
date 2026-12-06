#pragma once

constexpr char PUMP_WIFI_SSID[] = "your-wifi";
constexpr char PUMP_WIFI_PASSWORD[] = "your-wifi-password";
constexpr char PUMP_ORIGIN[] = "https://your-worker.example";
constexpr char PUMP_TOKEN[] = "replace-with-worker-pump-device-token";
// Paste the trusted root CA PEM for the HTTPS endpoint.
constexpr char PUMP_ROOT_CA[] = "";

// Example for a separate ESP32 DevKit, active-high control input.
// Use the same pin for both modes when they share one relay.
constexpr int IRRIGATION_PIN = 25;
constexpr int SPRAY_PIN = 25;
#define PUMP_RAIN_PIN 14
