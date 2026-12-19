#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <math.h>

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_SDA 8
#define OLED_SCL 9
#define OLED_ADDR 0x3C

#define MIC_PIN 1            // Analog output (A0) on GPIO 1
#define BTN_SA_PIN 4         // Button 1: cycle Sa presets (GPIO 4 to GND)
#define BTN_ACTION_PIN 5     // Button 2: tap = calibrate noise floor, hold = capture voice Sa

#define DEBOUNCE_MS 200
#define HOLD_THRESHOLD_MS 550

#define SAMPLE_COUNT 512
#define SAMPLE_DELAY_US 200

int noiseFloor = 75;         // Dynamic noise floor (can be re-calibrated via Button 2 tap)
#define MAX_SWING 1400
#define HYSTERESIS_BAND 24
#define MIN_FREQ_HZ 80.0f
#define MAX_FREQ_HZ 900.0f
#define IN_TUNE_CENTS 10

const float SA_PRESETS[] = {220.00f, 246.94f, 261.63f, 293.66f, 329.63f};
const int NUM_SA_PRESETS = sizeof(SA_PRESETS) / sizeof(SA_PRESETS[0]);
int saPresetIndex = 2;
float saBaseHz = SA_PRESETS[saPresetIndex];

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

float smoothedLevel = 0.0f;
float smoothedFreq = 0.0f;
float lastValidHz = 0.0f;
int samples[SAMPLE_COUNT];

int lastSaBtnState = HIGH;
uint32_t lastSaDebounce = 0;

int lastActBtnState = HIGH;
uint32_t actPressStartMs = 0;
bool actHoldHandled = false;

const char* stableSwara = "--";
const char* candidateSwara = "--";
int candidateCount = 0;

const char* statusBanner = "";
uint32_t statusUntilMs = 0;

struct SwaraInfo {
  const char* label;
  int semitone;
};

const SwaraInfo SWARA_TABLE[12] = {
  {"Sa",   0},
  {"Ri1",  1},
  {"Ri2",  2},
  {"Ga1",  2},
  {"Ga2",  3},
  {"Ma1",  5},
  {"Ma2",  6},
  {"Pa",   7},
  {"Da1",  8},
  {"Da2",  9},
  {"Ni1",  9},
  {"Ni2", 11}
};

void setBanner(const char* msg, uint32_t durationMs = 1500) {
  statusBanner = msg;
  statusUntilMs = millis() + durationMs;
}

void mapFreqToSwara(float freqHz, float saHz, const char*& outSwara, int& outCents, int& outOctave) {
  if (freqHz <= 0.0f || saHz <= 0.0f) {
    outSwara = "--";
    outCents = 0;
    outOctave = 0;
    return;
  }

  float exactSemitones = 12.0f * log2f(freqHz / saHz);
  int nearestSemi = (int)roundf(exactSemitones);
  float centsFloat = (exactSemitones - (float)nearestSemi) * 100.0f;
  outCents = constrain((int)roundf(centsFloat), -50, 50);

  int semiMod12 = ((nearestSemi % 12) + 12) % 12;
  outOctave = (int)floorf(exactSemitones / 12.0f);

  outSwara = "Sa";
  for (int i = 0; i < 12; i++) {
    if (SWARA_TABLE[i].semitone == semiMod12) {
      outSwara = SWARA_TABLE[i].label;
      break;
    }
  }
}

float estimatePitchHz(const int* buf, int count, float dcMean, float samplePeriodSec) {
  float upperThresh = dcMean + HYSTERESIS_BAND;
  float lowerThresh = dcMean - HYSTERESIS_BAND;

  bool armedLow = false;
  int firstCrossingIdx = -1;
  int lastCrossingIdx = -1;
  int crossingCount = 0;

  for (int i = 0; i < count; i++) {
    float v = (float)buf[i];
    if (v <= lowerThresh) {
      armedLow = true;
    } else if (armedLow && v >= upperThresh) {
      if (firstCrossingIdx < 0) {
        firstCrossingIdx = i;
      }
      lastCrossingIdx = i;
      crossingCount++;
      armedLow = false;
    }
  }

  if (crossingCount < 2 || lastCrossingIdx <= firstCrossingIdx) {
    return 0.0f;
  }

  int intervals = crossingCount - 1;
  float totalSpanSec = (float)(lastCrossingIdx - firstCrossingIdx) * samplePeriodSec;
  float avgPeriodSec = totalSpanSec / (float)intervals;
  if (avgPeriodSec <= 0.0f) {
    return 0.0f;
  }

  float freq = 1.0f / avgPeriodSec;
  if (freq < MIN_FREQ_HZ || freq > MAX_FREQ_HZ) {
    return 0.0f;
  }
  return freq;
}

void calibrateNoiseFloor() {
  setBanner("Calibrating floor...", 1200);
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 18);
  display.println("Keep quiet for 1s...");
  display.setCursor(0, 34);
  display.println("Sampling noise floor");
  display.display();

  int peakObserved = 0;
  for (int w = 0; w < 8; w++) {
    int minV = 4095;
    int maxV = 0;
    for (int i = 0; i < SAMPLE_COUNT; i++) {
      int s = analogRead(MIC_PIN);
      if (s < minV) minV = s;
      if (s > maxV) maxV = s;
      if (SAMPLE_DELAY_US > 0) delayMicroseconds(SAMPLE_DELAY_US);
    }
    int p2p = maxV - minV;
    if (p2p > peakObserved) peakObserved = p2p;
  }

  noiseFloor = constrain(peakObserved + 20, 25, 800);
  Serial.print("Calibrated noiseFloor: ");
  Serial.print(noiseFloor);
  Serial.print(" (quiet peak ");
  Serial.print(peakObserved);
  Serial.println(")");
  setBanner("Floor calibrated!", 1400);
}

void captureVoiceAsSa() {
  float candidateHz = (smoothedFreq >= MIN_FREQ_HZ && smoothedFreq <= MAX_FREQ_HZ) ? smoothedFreq : lastValidHz;
  if (candidateHz >= MIN_FREQ_HZ && candidateHz <= MAX_FREQ_HZ) {
    saBaseHz = candidateHz;
    Serial.print("Captured voice Sa: ");
    Serial.print(saBaseHz, 2);
    Serial.println(" Hz");
    setBanner("Sa captured!", 1500);
  } else {
    Serial.println("No valid voice pitch detected to set Sa.");
    setBanner("No pitch for Sa", 1300);
  }
}

void checkButtons() {
  uint32_t now = millis();

  // Button 1: cycle Sa preset
  int saReading = digitalRead(BTN_SA_PIN);
  if (saReading == LOW && lastSaBtnState == HIGH && (now - lastSaDebounce) > DEBOUNCE_MS) {
    lastSaDebounce = now;
    saPresetIndex = (saPresetIndex + 1) % NUM_SA_PRESETS;
    saBaseHz = SA_PRESETS[saPresetIndex];
    Serial.print("Sa preset: ");
    Serial.print(saBaseHz, 2);
    Serial.println(" Hz");
    setBanner("Sa preset changed", 1100);
  }
  lastSaBtnState = saReading;

  // Button 2: short tap = calibrate noiseFloor, long hold = capture current voice pitch as Sa
  int actReading = digitalRead(BTN_ACTION_PIN);
  if (actReading == LOW && lastActBtnState == HIGH) {
    actPressStartMs = now;
    actHoldHandled = false;
  } else if (actReading == LOW && !actHoldHandled && (now - actPressStartMs) >= HOLD_THRESHOLD_MS) {
    actHoldHandled = true;
    captureVoiceAsSa();
  } else if (actReading == HIGH && lastActBtnState == LOW) {
    if (!actHoldHandled && (now - actPressStartMs) >= 35) {
      calibrateNoiseFloor();
    }
  }
  lastActBtnState = actReading;
}

void drawTunerScale(int cents, bool active) {
  const int barX = 4;
  const int barW = 120;
  const int centerX = barX + (barW / 2);

  display.drawRect(barX, 34, barW, 8, SSD1306_WHITE);
  display.drawLine(centerX, 31, centerX, 44, SSD1306_WHITE);

  if (active) {
    int clampedCents = constrain(cents, -50, 50);
    int needleX = map(clampedCents, -50, 50, barX + 3, barX + barW - 4);
    if (abs(clampedCents) <= IN_TUNE_CENTS) {
      display.fillRect(centerX - 6, 35, 13, 6, SSD1306_WHITE);
    } else {
      display.fillRect(needleX - 2, 35, 5, 6, SSD1306_WHITE);
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(1200);

  pinMode(BTN_SA_PIN, INPUT_PULLUP);
  pinMode(BTN_ACTION_PIN, INPUT_PULLUP);

  analogReadResolution(12);
  analogSetPinAttenuation(MIC_PIN, ADC_11db);

  Wire.begin(OLED_SDA, OLED_SCL);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("SSD1306 allocation failed at 0x3C.");
    while (true) {
      delay(1000);
    }
  }

  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 12);
  display.println("Naada Swara Monitor");
  display.setCursor(0, 30);
  display.println("2 Buttons Ready");
  display.display();
  delay(800);
}

void loop() {
  checkButtons();

  int minVal = 4095;
  int maxVal = 0;
  long sum = 0;

  uint32_t tStart = micros();
  for (int i = 0; i < SAMPLE_COUNT; i++) {
    int s = analogRead(MIC_PIN);
    samples[i] = s;
    sum += s;
    if (s < minVal) minVal = s;
    if (s > maxVal) maxVal = s;
    if (SAMPLE_DELAY_US > 0) {
      delayMicroseconds(SAMPLE_DELAY_US);
    }
    if ((i & 63) == 0) {
      checkButtons();
    }
  }
  uint32_t elapsedUs = micros() - tStart;
  if (elapsedUs == 0) elapsedUs = 1;

  float samplePeriodSec = ((float)elapsedUs * 1e-6f) / (float)SAMPLE_COUNT;
  float dcMean = (float)sum / (float)SAMPLE_COUNT;
  int peakToPeak = maxVal - minVal;

  int rawPct = constrain(map(peakToPeak, noiseFloor, MAX_SWING, 0, 100), 0, 100);
  smoothedLevel = (smoothedLevel * 0.65f) + ((float)rawPct * 0.35f);
  int levelPct = (int)(smoothedLevel + 0.5f);

  float detectedHz = 0.0f;
  if (peakToPeak >= noiseFloor) {
    float rawHz = estimatePitchHz(samples, SAMPLE_COUNT, dcMean, samplePeriodSec);
    if (rawHz > 0.0f) {
      if (smoothedFreq <= 0.0f) {
        smoothedFreq = rawHz;
      } else {
        smoothedFreq = (smoothedFreq * 0.78f) + (rawHz * 0.22f);
      }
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
  int octaveOffset = 0;

  if (detectedHz > 0.0f) {
    mapFreqToSwara(detectedHz, saBaseHz, rawSwara, cents, octaveOffset);
    if (strcmp(rawSwara, candidateSwara) == 0) {
      candidateCount++;
      if (candidateCount >= 2) {
        stableSwara = rawSwara;
      }
    } else {
      candidateSwara = rawSwara;
      candidateCount = 1;
    }
  } else {
    stableSwara = "--";
    candidateSwara = "--";
    candidateCount = 0;
  }

  const char* tuneState = "WAIT";
  if (detectedHz > 0.0f) {
    if (abs(cents) <= IN_TUNE_CENTS) {
      tuneState = "IN TUNE";
    } else if (cents < 0) {
      tuneState = "FLAT";
    } else {
      tuneState = "SHARP";
    }
  }

  Serial.print("Floor:");
  Serial.print(noiseFloor);
  Serial.print(" | Sa:");
  Serial.print(saBaseHz, 1);
  Serial.print(" | P2P:");
  Serial.print(peakToPeak);
  Serial.print(" | Hz:");
  Serial.print(detectedHz, 1);
  Serial.print(" | Swara:");
  Serial.print(stableSwara);
  Serial.print(" | Cents:");
  Serial.print(cents);
  Serial.print(" | ");
  Serial.println(tuneState);

  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("SWARA  Sa=");
  display.print((int)roundf(saBaseHz));
  display.print("Hz");
  display.drawLine(0, 10, 127, 10, SSD1306_WHITE);

  if (millis() < statusUntilMs && statusBanner[0] != '\0') {
    display.setTextSize(1);
    display.setCursor(0, 17);
    display.println(statusBanner);
  } else if (detectedHz > 0.0f) {
    display.setTextSize(2);
    display.setCursor(0, 13);
    display.print(stableSwara);

    display.setTextSize(1);
    display.setCursor(52, 13);
    display.print(detectedHz, 1);
    display.print("Hz");

    display.setCursor(52, 22);
    display.print(tuneState);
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

  drawTunerScale(cents, detectedHz > 0.0f);

  display.drawRect(0, 48, 86, 7, SSD1306_WHITE);
  int barW = map(levelPct, 0, 100, 0, 82);
  if (barW > 0) {
    display.fillRect(2, 50, barW, 3, SSD1306_WHITE);
  }
  display.setCursor(90, 48);
  display.print("L:");
  display.print(levelPct);
  display.print("%");

  display.setCursor(0, 57);
  display.print("F:");
  display.print(noiseFloor);
  display.print(" P2P:");
  display.print(peakToPeak);

  display.display();
  delay(20);
}