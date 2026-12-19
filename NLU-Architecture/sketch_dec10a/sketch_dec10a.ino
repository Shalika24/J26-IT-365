#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <FastLED.h>
#include <ESP_I2S.h>
#include <math.h>

// ===================== 1. USER CONFIG =====================
const char* WIFI_SSID   = "iPhone";
const char* WIFI_PASS   = "2003@Ashen";

// IMPORTANT: Ensure this IP exactly matches your Laptop's current IP address!
const char* BACKEND_URL = "http://172.20.10.3:8080/api/v1/iot/pitch-feedback";
const char* LIVE_URL    = "http://172.20.10.3:8080/api/v1/iot/pitch-live";

// ===================== 2. UNIFIED PINOUT ==================
#define MIC_PIN         1    // Analog Mic A0 (ADC1_CH0)
#define LED_PIN         4    // WS2812 DIN
#define BTN_SA_PIN      5    // Button 1: Tap = cycle Sa preset, Hold = capture voice Sa
#define BTN_AI_PIN      6    // Button 2: Tap = Ask AI (Spring Boot), Hold = calibrate floor
#define OLED_SDA        8    // I2C SDA
#define OLED_SCL        9    // I2C SCL
#define I2S_BCLK        15   // MAX98357A BCLK
#define I2S_LRC         16   // MAX98357A LRC
#define I2S_DIN         17   // MAX98357A DIN

// ===================== 3. TUNING CONSTANTS ================
#define SCREEN_WIDTH    128
#define SCREEN_HEIGHT   64
#define OLED_ADDR       0x3C

#define NUM_LEDS        10   
#define LED_BRIGHTNESS  40

#define DEBOUNCE_MS       50
#define HOLD_THRESHOLD_MS 550

#define SAMPLE_COUNT    512
#define SAMPLE_DELAY_US 200  
#define MAX_SWING       1400
#define HYSTERESIS_BAND 24
#define MIN_FREQ_HZ     80.0f
#define MAX_FREQ_HZ     900.0f
#define IN_TUNE_CENTS   10

int noiseFloor = 95;         

const float SA_PRESETS[] = {220.00f, 246.94f, 261.63f, 293.66f, 329.63f};
const int NUM_SA_PRESETS = sizeof(SA_PRESETS) / sizeof(SA_PRESETS[0]);
int saPresetIndex = 2;
volatile float saBaseHz = 261.63f;

// ===================== 4. OBJECTS & STATE =================
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
CRGB leds[NUM_LEDS];
I2SClass i2s;
WiFiClient wifiClient; // Global WiFi Client for HTTP requests

int samples[SAMPLE_COUNT];
float smoothedLevel = 0.0f;
float smoothedFreq  = 0.0f;
float lastValidHz   = 0.0f;
int   lastCents     = 0;

const char* stableSwara    = "--";
const char* candidateSwara = "--";
int candidateCount = 0;

String statusBanner = "";
uint32_t statusUntilMs = 0;

int lastBtn1State = HIGH;
uint32_t btn1PressMs = 0;
bool btn1HoldDone = false;

int lastBtn2State = HIGH;
uint32_t btn2PressMs = 0;
bool btn2HoldDone = false;

struct SwaraInfo {
  const char* label;
  int semitone;
};

const SwaraInfo SWARA_TABLE[12] = {
  {"Sa",  0}, {"Ri1", 1}, {"Ri2", 2}, {"Ga1", 3},
  {"Ga2", 4}, {"Ma1", 5}, {"Ma2", 6}, {"Pa",  7},
  {"Da1", 8}, {"Da2", 9}, {"Ni1", 10}, {"Ni2", 11}
};

void setBanner(const String& msg, uint32_t durationMs = 1800) {
  statusBanner = msg;
  statusUntilMs = millis() + durationMs;
}

// ===================== 5. I2S SA DRONE (CORE 0) ===========
void droneTask(void* param) {
  const int sampleRate = 16000;
  const int chunkSamples = 256;
  int16_t outBuf[chunkSamples];
  float phaseSa = 0.0f, phasePa = 0.0f;
  const float twoPi = 2.0f * PI;

  while (true) {
    float fSa = saBaseHz * 0.5f;
    float fPa = fSa * 1.5f;
    float incSa = twoPi * fSa / sampleRate;
    float incPa = twoPi * fPa / sampleRate;

    for (int i = 0; i < chunkSamples; i++) {
      float sample = (0.65f * sinf(phaseSa) + 0.35f * sinf(phasePa)) * 1200.0f;
      outBuf[i] = (int16_t)sample;
      phaseSa += incSa; if (phaseSa >= twoPi) phaseSa -= twoPi;
      phasePa += incPa; if (phasePa >= twoPi) phasePa -= twoPi;
    }
    i2s.write((uint8_t*)outBuf, sizeof(outBuf));
  }
}

// ===================== 5b. LIVE TELEMETRY TASK (CORE 0) ===
// loop() (core 1) publishes one consistent snapshot per analysis window;
// this task POSTs it to /pitch-live so HTTP latency never stalls pitch detection.
#define LIVE_INTERVAL_MS        250   // while singing (~4 frames/s)
#define LIVE_SILENT_INTERVAL_MS 1000  // heartbeat while silent
#define LIVE_BACKOFF_MS         3000  // pause after a failed POST (backend down)

struct LiveFrame {
  float saHz;
  float detectedHz;
  char  swara[6];
  int   cents;
  bool  active;
  int   noiseFloor;
};

portMUX_TYPE liveMux = portMUX_INITIALIZER_UNLOCKED;
LiveFrame liveFrame = {261.63f, 0.0f, "--", 0, false, 95};

void publishLiveFrame(float hz, const char* swara, int cents, bool active) {
  LiveFrame f;
  f.saHz = saBaseHz;
  f.detectedHz = active ? hz : 0.0f;
  strncpy(f.swara, active ? swara : "--", sizeof(f.swara) - 1);
  f.swara[sizeof(f.swara) - 1] = '\0';
  f.cents = active ? cents : 0;
  f.active = active;
  f.noiseFloor = noiseFloor;
  portENTER_CRITICAL(&liveMux);
  liveFrame = f;
  portEXIT_CRITICAL(&liveMux);
}

void telemetryTask(void* param) {
  WiFiClient liveClient;   // OWN socket - never share with the Button-2 request on core 1
  HTTPClient http;
  http.setReuse(false);
  char body[200];
  uint32_t lastSentMs = 0;
  bool lastActive = false;

  while (true) {
    vTaskDelay(pdMS_TO_TICKS(50));
    if (WiFi.status() != WL_CONNECTED) continue;

    LiveFrame f;
    portENTER_CRITICAL(&liveMux);
    f = liveFrame;
    portEXIT_CRITICAL(&liveMux);

    // Send immediately when voice starts/stops, otherwise rate-limit.
    uint32_t now = millis();
    bool transition = (f.active != lastActive);
    uint32_t gap = f.active ? LIVE_INTERVAL_MS : LIVE_SILENT_INTERVAL_MS;
    if (!transition && (now - lastSentMs) < gap) continue;

    const char* status = !f.active ? "SILENT"
                       : (abs(f.cents) <= IN_TUNE_CENTS ? "IN_TUNE" : (f.cents < 0 ? "FLAT" : "SHARP"));
    int len = snprintf(body, sizeof(body),
      "{\"deviceId\":\"esp32-naada-01\",\"saHz\":%.2f,\"detectedHz\":%.2f,\"swara\":\"%s\","
      "\"cents\":%d,\"status\":\"%s\",\"noiseFloor\":%d}",
      f.saHz, f.detectedHz, f.swara, f.cents, status, f.noiseFloor);

    http.begin(liveClient, LIVE_URL);
    http.setConnectTimeout(600);
    http.setTimeout(600);
    http.addHeader("Content-Type", "application/json");
    int code = http.POST((uint8_t*)body, len);
    http.end();

    lastSentMs = millis();
    lastActive = f.active;

    if (code >= 200 && code < 300) {
      Serial.print(f.active ? "~" : ".");   // ~ = voiced frame sent, . = silent heartbeat
    } else {
      Serial.printf("\n[live] POST %s failed: %d (%s) - retry in %ds\n",
                    LIVE_URL, code, http.errorToString(code).c_str(), LIVE_BACKOFF_MS / 1000);
      vTaskDelay(pdMS_TO_TICKS(LIVE_BACKOFF_MS));
    }
  }
}

// ===================== 6. PITCH & SWARA ===================
void mapFreqToSwara(float freqHz, float saHz, const char*& outSwara, int& outCents) {
  if (freqHz <= 0.0f || saHz <= 0.0f) {
    outSwara = "--";
    outCents = 0;
    return;
  }
  float exactSemitones = 12.0f * log2f(freqHz / saHz);
  int nearestSemi = (int)roundf(exactSemitones);
  outCents = constrain((int)roundf((exactSemitones - nearestSemi) * 100.0f), -50, 50);
  int idx = ((nearestSemi % 12) + 12) % 12;
  outSwara = SWARA_TABLE[idx].label;
}

float estimatePitchHz(const int* buf, int count, float dcMean, float samplePeriodSec) {
  float upperThresh = dcMean + HYSTERESIS_BAND;
  float lowerThresh = dcMean - HYSTERESIS_BAND;
  bool armedLow = false;
  int firstIdx = -1, lastIdx = -1, crossings = 0;

  for (int i = 0; i < count; i++) {
    float v = (float)buf[i];
    if (v <= lowerThresh) {
      armedLow = true;
    } else if (armedLow && v >= upperThresh) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
      crossings++;
      armedLow = false;
    }
  }
  if (crossings < 2 || lastIdx <= firstIdx) return 0.0f;
  float avgPeriod = ((float)(lastIdx - firstIdx) * samplePeriodSec) / (float)(crossings - 1);
  if (avgPeriod <= 0.0f) return 0.0f;
  float freq = 1.0f / avgPeriod;
  return (freq >= MIN_FREQ_HZ && freq <= MAX_FREQ_HZ) ? freq : 0.0f;
}

// ===================== 7. LED & OLED HELPERS ==============
void updateLedTuner(int cents, bool active) {
  FastLED.clear();
  if (active) {
    int centerIdx = NUM_LEDS / 2;
    if (abs(cents) <= IN_TUNE_CENTS) {
      leds[centerIdx] = CRGB::Green;
      if (centerIdx > 0) leds[centerIdx - 1] = CRGB::Green;
    } else {
      int ledIdx = map(constrain(cents, -50, 50), -50, 50, 0, NUM_LEDS - 1);
      leds[ledIdx] = (cents < 0) ? CRGB::Blue : CRGB::Red;
    }
  }
  FastLED.show();
}

void drawTunerScale(int cents, bool active) {
  const int barX = 4, barW = 120, centerX = 64;
  display.drawRect(barX, 34, barW, 8, SSD1306_WHITE);
  display.drawLine(centerX, 31, centerX, 44, SSD1306_WHITE);
  if (active) {
    int clamped = constrain(cents, -50, 50);
    int needleX = map(clamped, -50, 50, barX + 3, barX + barW - 4);
    if (abs(clamped) <= IN_TUNE_CENTS) {
      display.fillRect(centerX - 6, 35, 13, 6, SSD1306_WHITE);
    } else {
      display.fillRect(needleX - 2, 35, 5, 6, SSD1306_WHITE);
    }
  }
}

// ===================== 8. ACTIONS =========================
void calibrateNoiseFloor() {
  display.clearDisplay();
  display.setTextSize(1);
  display.setCursor(0, 20);
  display.println("Keep quiet...");
  display.println("Calibrating floor");
  display.display();

  int peakObserved = 0;
  for (int w = 0; w < 8; w++) {
    int minV = 4095, maxV = 0;
    for (int i = 0; i < SAMPLE_COUNT; i++) {
      int s = analogRead(MIC_PIN);
      if (s < minV) minV = s;
      if (s > maxV) maxV = s;
      delayMicroseconds(SAMPLE_DELAY_US);
    }
    if ((maxV - minV) > peakObserved) peakObserved = maxV - minV;
  }
  noiseFloor = constrain(peakObserved + 20, 25, 800);
  Serial.println("\nCalibrated noiseFloor: " + String(noiseFloor));
  setBanner("Floor: " + String(noiseFloor), 1600);
}

void captureVoiceAsSa() {
  float hz = (smoothedFreq >= MIN_FREQ_HZ) ? smoothedFreq : lastValidHz;
  if (hz >= MIN_FREQ_HZ && hz <= MAX_FREQ_HZ) {
    saBaseHz = hz;
    Serial.println("\nCaptured voice Sa: " + String(saBaseHz, 2) + " Hz");
    setBanner("Sa=" + String((int)roundf(saBaseHz)) + "Hz Set!", 1800);
  } else {
    Serial.println("\nNo voice pitch to capture for Sa.");
    setBanner("Sing to set Sa", 1500);
  }
}

void sendOffPitchToBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("\nWiFi Offline - cannot POST");
    setBanner("WiFi Offline", 2000);
    return;
  }

  display.clearDisplay();
  display.setTextSize(1);
  display.setCursor(0, 24);
  display.println("Asking Naada AI...");
  display.display();

  HTTPClient http;
  http.begin(wifiClient, BACKEND_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Connection", "close");
  http.setTimeout(8000);

  String status = (abs(lastCents) <= IN_TUNE_CENTS) ? "IN_TUNE" : (lastCents < 0 ? "FLAT" : "SHARP");
  String payload = "{\"deviceId\":\"esp32-naada-01\",\"saHz\":" + String(saBaseHz, 2) +
                   ",\"detectedHz\":" + String(lastValidHz, 2) +
                   ",\"swara\":\"" + String(stableSwara) +
                   "\",\"cents\":" + String(lastCents) +
                   ",\"status\":\"" + status + "\"}";

  Serial.println("\nPOST AI -> " + payload);
  int code = http.POST(payload);
  if (code > 0) {
    String resp = http.getString();
    Serial.println("Backend AI (" + String(code) + "): " + resp);
    int keyIdx = resp.indexOf("\"oledTip\":\"");
    if (keyIdx >= 0) {
      int start = keyIdx + 11;
      int end = resp.indexOf("\"", start);
      setBanner((end > start) ? resp.substring(start, end) : "AI Tip OK", 4000);
    } else {
      setBanner("AI Feedback OK", 3000);
    }
  } else {
    Serial.println("HTTP Error: " + http.errorToString(code));
    setBanner("HTTP Err " + String(code), 3000);
  }
  http.end();
}

void checkButtons() {
  uint32_t now = millis();

  // Button 1 
  int b1 = digitalRead(BTN_SA_PIN);
  if (b1 == LOW && lastBtn1State == HIGH) {
    btn1PressMs = now;
    btn1HoldDone = false;
  } else if (b1 == LOW && !btn1HoldDone && (now - btn1PressMs) >= HOLD_THRESHOLD_MS) {
    btn1HoldDone = true;
    captureVoiceAsSa();
  } else if (b1 == HIGH && lastBtn1State == LOW) {
    if (!btn1HoldDone && (now - btn1PressMs) >= DEBOUNCE_MS) {
      saPresetIndex = (saPresetIndex + 1) % NUM_SA_PRESETS;
      saBaseHz = SA_PRESETS[saPresetIndex];
      Serial.println("\nSa preset: " + String(saBaseHz, 2) + " Hz");
      setBanner("Sa=" + String((int)roundf(saBaseHz)) + "Hz", 1400);
    }
  }
  lastBtn1State = b1;

  // Button 2 
  int b2 = digitalRead(BTN_AI_PIN);
  if (b2 == LOW && lastBtn2State == HIGH) {
    btn2PressMs = now;
    btn2HoldDone = false;
  } else if (b2 == LOW && !btn2HoldDone && (now - btn2PressMs) >= HOLD_THRESHOLD_MS) {
    btn2HoldDone = true;
    calibrateNoiseFloor();
  } else if (b2 == HIGH && lastBtn2State == LOW) {
    if (!btn2HoldDone && (now - btn2PressMs) >= DEBOUNCE_MS) {
      sendOffPitchToBackend();
    }
  }
  lastBtn2State = b2;
}

// ===================== 9. SETUP & LOOP ====================
void setup() {
  Serial.begin(115200);
  delay(1000);

  pinMode(BTN_SA_PIN, INPUT_PULLUP);
  pinMode(BTN_AI_PIN, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(MIC_PIN, ADC_11db);

  Wire.begin(OLED_SDA, OLED_SCL);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("SSD1306 init failed at 0x3C");
    while (true) delay(1000);
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 10);
  display.println("NAADA SWARA MONITOR");
  display.setCursor(0, 26);
  display.println("LED + WiFi Init...");
  display.display();

  FastLED.addLeds<WS2812B, LED_PIN, GRB>(leds, NUM_LEDS);
  FastLED.setBrightness(LED_BRIGHTNESS);
  fill_solid(leds, NUM_LEDS, CRGB::Blue);
  FastLED.show();
  delay(1000);
  FastLED.clear();
  FastLED.show();

  i2s.setPins(I2S_BCLK, I2S_LRC, I2S_DIN);
  if (i2s.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO)) {
    xTaskCreatePinnedToCore(droneTask, "SaDrone", 4096, NULL, 1, NULL, 0);
  } else {
    Serial.println("I2S init failed");
  }

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t tWifi = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - tWifi < 15000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi Connected!" : "\nWiFi Offline Mode");

  // Fire up the Telemetry task on Core 0
  xTaskCreatePinnedToCore(telemetryTask, "TelemetryTask", 6144, NULL, 1, NULL, 0);
}

void loop() {
  checkButtons();

  int minV = 4095, maxV = 0;
  long sum = 0;
  uint32_t t0 = micros();
  for (int i = 0; i < SAMPLE_COUNT; i++) {
    int s = analogRead(MIC_PIN);
    samples[i] = s;
    sum += s;
    if (s < minV) minV = s;
    if (s > maxV) maxV = s;
    delayMicroseconds(SAMPLE_DELAY_US);
    if ((i & 63) == 0) checkButtons();
  }
  uint32_t elapsedUs = micros() - t0;
  float samplePeriodSec = ((float)(elapsedUs > 0 ? elapsedUs : 1) * 1e-6f) / (float)SAMPLE_COUNT;
  float dcMean = (float)sum / (float)SAMPLE_COUNT;
  int p2p = maxV - minV;

  int rawPct = constrain(map(p2p, noiseFloor, MAX_SWING, 0, 100), 0, 100);
  smoothedLevel = (smoothedLevel * 0.65f) + (rawPct * 0.35f);
  int levelPct = (int)(smoothedLevel + 0.5f);

  float detectedHz = 0.0f;
  if (p2p >= noiseFloor) {
    float rawHz = estimatePitchHz(samples, SAMPLE_COUNT, dcMean, samplePeriodSec);
    if (rawHz > 0.0f) {
      smoothedFreq = (smoothedFreq <= 0.0f) ? rawHz : (smoothedFreq * 0.78f + rawHz * 0.22f);
      detectedHz = smoothedFreq;
      lastValidHz = detectedHz;
    } else {
      smoothedFreq *= 0.65f;
      if (smoothedFreq < MIN_FREQ_HZ) smoothedFreq = 0.0f;
    }
  } else {
    smoothedFreq = 0.0f;
  }

  const char* rawSwara = "--";
  int cents = 0;
  if (detectedHz > 0.0f) {
    mapFreqToSwara(detectedHz, saBaseHz, rawSwara, cents);
    lastCents = cents;
    if (strcmp(rawSwara, candidateSwara) == 0) {
      if (++candidateCount >= 2) stableSwara = rawSwara;
    } else {
      candidateSwara = rawSwara;
      candidateCount = 1;
    }
  } else {
    stableSwara = "--";
    candidateSwara = "--";
    candidateCount = 0;
  }

  bool active = (detectedHz > 0.0f);
  updateLedTuner(cents, active);
  const char* liveSwara = (strcmp(stableSwara, "--") == 0) ? rawSwara : stableSwara;
  publishLiveFrame(detectedHz, liveSwara, cents, active);   // -> telemetryTask -> /pitch-live -> app

  // Render OLED
  display.clearDisplay();
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("NAADA  Sa=");
  display.print((int)roundf(saBaseHz));
  display.print("Hz");
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);

  if (millis() < statusUntilMs && statusBanner.length() > 0) {
    display.setCursor(0, 16);
    display.println(statusBanner);
  } else if (active) {
    display.setTextSize(2);
    display.setCursor(0, 13);
    display.print(stableSwara);
    display.setTextSize(1);
    display.setCursor(52, 13);
    display.print(detectedHz, 1);
    display.print("Hz");
    display.setCursor(52, 22);
    display.print(abs(cents) <= IN_TUNE_CENTS ? "IN TUNE" : (cents < 0 ? "FLAT" : "SHARP"));
    display.print(" ");
    if (cents > 0) display.print("+");
    display.print(cents);
    display.print("c");
  } else {
    display.setTextSize(2);
    display.setCursor(0, 13);
    display.println("--");
    display.setTextSize(1);
    display.setCursor(42, 18);
    display.println("Hum / Sing");
  }

  drawTunerScale(cents, active);

  display.setTextSize(1);
  display.setCursor(0, 54);
  display.print("P2P:");
  display.print(p2p);
  display.print(WiFi.status() == WL_CONNECTED ? "  WiFi:OK" : "  WiFi:--");
  display.display();
  delay(20);
}