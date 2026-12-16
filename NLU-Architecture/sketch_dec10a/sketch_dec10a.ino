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
// Replace with your Spring Boot machine's local IPv4 address (e.g., 192.168.1.105)
const char* BACKEND_URL = "http://172.20.10.3:8080/api/v1/iot/pitch-feedback";

// ===================== 2. MASTER PINOUT ===================
#define MIC_PIN         1    // Analog Mic A0 (ADC1_CH0)
#define LED_PIN         4    // WS2812 DIN
#define BTN_SET_SA      5    // Button 1: Set Sa to current voice
#define BTN_ASK_AI      6    // Button 2: POST off-pitch event to Spring Boot
#define OLED_SDA        8    // I2C SDA
#define OLED_SCL        9    // I2C SCL
#define I2S_BCLK        15   // MAX98357A BCLK
#define I2S_LRC         16   // MAX98357A LRC
#define I2S_DIN         17   // MAX98357A DIN

// ===================== 3. HARDWARE CONSTANTS ==============
#define SCREEN_WIDTH    128
#define SCREEN_HEIGHT   64
#define OLED_ADDR       0x3C

#define NUM_LEDS        10   // Adjust to match your cut WS2812 strip (8-10)
#define LED_BRIGHTNESS  40   // Keep moderate so USB 5V doesn't brown out

#define SAMPLE_COUNT    512
#define SAMPLE_DELAY_US 125  // ~8 kHz sampling rate
#define NOISE_FLOOR     105  // Calibrated baseline; adjust if needed
#define MIN_FREQ_HZ     80.0f
#define MAX_FREQ_HZ     900.0f
#define IN_TUNE_CENTS   10

// ===================== 4. OBJECTS & STATE =================
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
CRGB leds[NUM_LEDS];
I2SClass i2s;

volatile float saBaseHz = 261.63f; // Default C4 (Sa)
float smoothedFreq      = 0.0f;
float lastValidHz       = 0.0f;
int   lastCents         = 0;
String lastSwara        = "--";
String aiTipBanner      = "";
uint32_t bannerUntilMs  = 0;

int16_t audioBuf[SAMPLE_COUNT];
float   yinBuf[SAMPLE_COUNT / 2];

struct SwaraInfo {
  const char* label;
  int semitone;
};

const SwaraInfo SWARA_TABLE[12] = {
  {"Sa",  0}, {"Ri1", 1}, {"Ri2", 2}, {"Ga1", 3},
  {"Ga2", 4}, {"Ma1", 5}, {"Ma2", 6}, {"Pa",  7},
  {"Da1", 8}, {"Da2", 9}, {"Ni1", 10}, {"Ni2", 11}
};

// ===================== 5. I2S SA DRONE (CORE 0) ===========
void droneTask(void* param) {
  const int sampleRate = 16000;
  const int chunkSamples = 256;
  int16_t outBuf[chunkSamples];

  float phaseSa = 0.0f;
  float phasePa = 0.0f;
  const float twoPi = 2.0f * PI;

  while (true) {
    float fSa = saBaseHz * 0.5f;   // Lower octave Sa drone for warm reference
    float fPa = fSa * 1.5f;        // Perfect fifth (Pa) harmonic
    float incSa = twoPi * fSa / sampleRate;
    float incPa = twoPi * fPa / sampleRate;

    for (int i = 0; i < chunkSamples; i++) {
      // Soft mix (keep amplitude low so it doesn't overpower the mic)
      float sample = (0.65f * sinf(phaseSa) + 0.35f * sinf(phasePa)) * 2200.0f;
      outBuf[i] = (int16_t)sample;

      phaseSa += incSa;
      if (phaseSa >= twoPi) phaseSa -= twoPi;
      phasePa += incPa;
      if (phasePa >= twoPi) phasePa -= twoPi;
    }
    i2s.write((uint8_t*)outBuf, sizeof(outBuf));
  }
}

// ===================== 6. YIN PITCH DETECTOR ==============
float detectPitchYIN(const int16_t* buf, int n, float sampleRate) {
  int halfN = n / 2;
  int minLag = (int)(sampleRate / MAX_FREQ_HZ);
  int maxLag = (int)(sampleRate / MIN_FREQ_HZ);
  if (maxLag >= halfN) maxLag = halfN - 1;

  // Step 1: Difference function
  yinBuf[0] = 1.0f;
  float runningSum = 0.0f;
  int bestLag = -1;
  const float threshold = 0.15f;

  for (int tau = 1; tau <= maxLag; tau++) {
    float diffSum = 0.0f;
    for (int j = 0; j < halfN; j++) {
      float delta = (float)(buf[j] - buf[j + tau]);
      diffSum += delta * delta;
    }
    runningSum += diffSum;
    // Step 2: Cumulative Mean Normalized Difference (CMNDF)
    yinBuf[tau] = (runningSum > 0.0f) ? (diffSum * tau / runningSum) : 1.0f;
  }

  // Step 3: Absolute threshold
  for (int tau = minLag; tau <= maxLag; tau++) {
    if (yinBuf[tau] < threshold) {
      while (tau + 1 <= maxLag && yinBuf[tau + 1] < yinBuf[tau]) {
        tau++;
      }
      bestLag = tau;
      break;
    }
  }

  if (bestLag < 0) return 0.0f;

  // Step 4: Parabolic interpolation for sub-sample accuracy
  float refinedLag = (float)bestLag;
  if (bestLag > 1 && bestLag < maxLag) {
    float s0 = yinBuf[bestLag - 1];
    float s1 = yinBuf[bestLag];
    float s2 = yinBuf[bestLag + 1];
    float denom = 2.0f * (2.0f * s1 - s2 - s0);
    if (fabsf(denom) > 1e-6f) {
      refinedLag += (s2 - s0) / denom;
    }
  }

  float freq = sampleRate / refinedLag;
  return (freq >= MIN_FREQ_HZ && freq <= MAX_FREQ_HZ) ? freq : 0.0f;
}

// ===================== 7. SWARA MAPPER ====================
void mapFreqToSwara(float freqHz, float saHz, String& outSwara, int& outCents) {
  float exactSemitones = 12.0f * log2f(freqHz / saHz);
  int nearestSemi = (int)roundf(exactSemitones);
  outCents = constrain((int)roundf((exactSemitones - nearestSemi) * 100.0f), -50, 50);
  int idx = ((nearestSemi % 12) + 12) % 12;
  outSwara = SWARA_TABLE[idx].label;
}

// ===================== 8. WS2812 TUNER BAR ================
void updateLedTuner(int cents, bool active) {
  FastLED.clear();
  if (!active) {
    FastLED.show();
    return;
  }

  int centerIdx = NUM_LEDS / 2;
  if (abs(cents) <= IN_TUNE_CENTS) {
    // Green center lock
    leds[centerIdx] = CRGB::Green;
    if (centerIdx > 0) leds[centerIdx - 1] = CRGB::Green;
  } else {
    int ledIdx = map(constrain(cents, -50, 50), -50, 50, 0, NUM_LEDS - 1);
    leds[ledIdx] = (cents < 0) ? CRGB::Blue : CRGB::Red; // Blue = Flat, Red = Sharp
  }
  FastLED.show();
}

// ===================== 9. SPRING BOOT HTTP POST ===========
void sendOffPitchToBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    aiTipBanner = "WiFi Offline";
    bannerUntilMs = millis() + 2000;
    return;
  }

  HTTPClient http;
  http.begin(BACKEND_URL);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(8000);

  String status = (abs(lastCents) <= IN_TUNE_CENTS) ? "IN_TUNE" : (lastCents < 0 ? "FLAT" : "SHARP");
  String payload = "{";
  payload += "\"deviceId\":\"esp32-naada-01\",";
  payload += "\"saHz\":" + String(saBaseHz, 2) + ",";
  payload += "\"detectedHz\":" + String(lastValidHz, 2) + ",";
  payload += "\"swara\":\"" + lastSwara + "\",";
  payload += "\"cents\":" + String(lastCents) + ",";
  payload += "\"status\":\"" + status + "\"";
  payload += "}";

  Serial.println("POST -> " + payload);
  int httpCode = http.POST(payload);

  if (httpCode > 0) {
    String resp = http.getString();
    Serial.println("Backend (" + String(httpCode) + "): " + resp);
    // Extract short "oledTip" field if present
    int keyIdx = resp.indexOf("\"oledTip\":\"");
    if (keyIdx >= 0) {
      int start = keyIdx + 11;
      int end = resp.indexOf("\"", start);
      aiTipBanner = (end > start) ? resp.substring(start, end) : "Tip received!";
    } else {
      aiTipBanner = "AI Feedback OK";
    }
  } else {
    Serial.println("HTTP Error: " + http.errorToString(httpCode));
    aiTipBanner = "Server Err " + String(httpCode);
  }
  http.end();
  bannerUntilMs = millis() + 4000;
}

// ===================== 10. SETUP & LOOP ===================
void setup() {
  Serial.begin(115200);
  delay(1000);

  pinMode(BTN_SET_SA, INPUT_PULLUP);
  pinMode(BTN_ASK_AI, INPUT_PULLUP);
  analogReadResolution(12);
  analogSetPinAttenuation(MIC_PIN, ADC_11db);

  // OLED
  Wire.begin(OLED_SDA, OLED_SCL);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("OLED init failed");
    while (true) delay(1000);
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 10);
  display.println("NAADA SWARA MONITOR");
  display.setCursor(0, 26);
  display.println("Connecting WiFi...");
  display.display();

  // WS2812
  FastLED.addLeds<WS2812B, LED_PIN, GRB>(leds, NUM_LEDS);
  FastLED.setBrightness(LED_BRIGHTNESS);
  FastLED.clear();
  FastLED.show();

  // I2S MAX98357A Drone on Core 0
  i2s.setPins(I2S_BCLK, I2S_LRC, I2S_DIN);
  if (i2s.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO)) {
    xTaskCreatePinnedToCore(droneTask, "SaDrone", 4096, NULL, 1, NULL, 0);
  } else {
    Serial.println("I2S init failed");
  }

  // Wi-Fi
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t wifiStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStart < 8000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi Connected!" : "\nWiFi Offline Mode");
}

void loop() {
  // 1. Sample microphone
  int minV = 4095, maxV = 0;
  long sum = 0;
  uint32_t t0 = micros();
  for (int i = 0; i < SAMPLE_COUNT; i++) {
    int s = analogRead(MIC_PIN);
    audioBuf[i] = (int16_t)s;
    sum += s;
    if (s < minV) minV = s;
    if (s > maxV) maxV = s;
    delayMicroseconds(SAMPLE_DELAY_US);
  }
  uint32_t elapsedUs = micros() - t0;
  float sampleRate = (SAMPLE_COUNT * 1e6f) / (float)(elapsedUs > 0 ? elapsedUs : 1);
  int16_t dcMean = (int16_t)(sum / SAMPLE_COUNT);
  int p2p = maxV - minV;

  // Remove DC offset for YIN
  for (int i = 0; i < SAMPLE_COUNT; i++) {
    audioBuf[i] -= dcMean;
  }

  // 2. Pitch & Swara
  float detectedHz = 0.0f;
  if (p2p >= NOISE_FLOOR) {
    float rawHz = detectPitchYIN(audioBuf, SAMPLE_COUNT, sampleRate);
    if (rawHz > 0.0f) {
      smoothedFreq = (smoothedFreq <= 0.0f) ? rawHz : (0.75f * smoothedFreq + 0.25f * rawHz);
      detectedHz = smoothedFreq;
      lastValidHz = detectedHz;
      mapFreqToSwara(detectedHz, saBaseHz, lastSwara, lastCents);
    }
  } else {
    smoothedFreq = 0.0f;
  }

  // 3. Button 1 (GPIO 5): Set Sa to current voice
  if (digitalRead(BTN_SET_SA) == LOW && lastValidHz >= MIN_FREQ_HZ) {
    saBaseHz = lastValidHz;
    aiTipBanner = "Sa=" + String((int)roundf(saBaseHz)) + "Hz Set!";
    bannerUntilMs = millis() + 1800;
    delay(250);
  }

  // 4. Button 2 (GPIO 6): Send off-pitch event to Spring Boot -> Render NLU
  if (digitalRead(BTN_ASK_AI) == LOW) {
    display.clearDisplay();
    display.setCursor(0, 24);
    display.println("Asking Naada AI...");
    display.display();
    sendOffPitchToBackend();
    delay(300);
  }

  // 5. Update WS2812 & OLED
  bool active = (detectedHz > 0.0f);
  updateLedTuner(lastCents, active);

  display.clearDisplay();
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("NAADA  Sa=");
  display.print((int)roundf(saBaseHz));
  display.print("Hz");
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);

  if (millis() < bannerUntilMs) {
    display.setCursor(0, 16);
    display.println(aiTipBanner);
  } else if (active) {
    display.setTextSize(2);
    display.setCursor(0, 15);
    display.print(lastSwara);
    display.setTextSize(1);
    display.setCursor(52, 15);
    display.print(detectedHz, 1);
    display.print("Hz");
    display.setCursor(52, 26);
    display.print(abs(lastCents) <= IN_TUNE_CENTS ? "IN TUNE" : (lastCents < 0 ? "FLAT" : "SHARP"));
    display.print(" ");
    display.print(lastCents);
    display.print("c");
  } else {
    display.setTextSize(2);
    display.setCursor(0, 15);
    display.println("--");
    display.setTextSize(1);
    display.setCursor(38, 20);
    display.println("Sing / Hum");
  }

  display.setTextSize(1);
  display.setCursor(0, 54);
  display.print("P2P:");
  display.print(p2p);
  display.print(WiFi.status() == WL_CONNECTED ? "  WiFi:OK" : "  WiFi:--");
  display.display();
}