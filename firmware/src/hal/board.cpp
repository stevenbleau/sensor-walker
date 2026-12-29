#include "board.h"

#include <HX711.h>
#include <config.h>
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <esp_timer.h>
#include <soc/gpio_struct.h>

namespace {

HX711 hx[2];
const uint8_t kDt[2] = {HX_LEFT_DT_PIN, HX_RIGHT_DT_PIN};
const uint8_t kSck[2] = {HX_LEFT_SCK_PIN, HX_RIGHT_SCK_PIN};
const uint8_t kWheel[2] = {WHEEL_LEFT_PIN, WHEEL_RIGHT_PIN};

wl::PulseCounter counter[2];
bool configured[2] = {false, false};
bool countFalling = true;
portMUX_TYPE counterLock = portMUX_INITIALIZER_UNLOCKED;

// One counting edge per magnet. The 10 ms ignore window is inside PulseCounter::onEdge, which is
// inline, so the whole handler sits in RAM as an interrupt handler should.
void IRAM_ATTR onLeftEdge() {
  portENTER_CRITICAL_ISR(&counterLock);
  counter[wl::LEFT].onEdge((uint32_t)(esp_timer_get_time() / 1000LL));
  portEXIT_CRITICAL_ISR(&counterLock);
}
void IRAM_ATTR onRightEdge() {
  portENTER_CRITICAL_ISR(&counterLock);
  counter[wl::RIGHT].onEdge((uint32_t)(esp_timer_get_time() / 1000LL));
  portEXIT_CRITICAL_ISR(&counterLock);
}

void attachCounting() {
  for (int s = 0; s < 2; s++) {
    if (!configured[s]) continue;
    detachInterrupt(digitalPinToInterrupt(kWheel[s]));
    attachInterrupt(digitalPinToInterrupt(kWheel[s]), s == wl::LEFT ? onLeftEdge : onRightEdge,
                    countFalling ? FALLING : RISING);
  }
}

}  // namespace

namespace board {

void begin(const wl::Config& cfg) {
  countFalling = cfg.countOnFallingEdge;
  for (int s = 0; s < 2; s++) {
    configured[s] = cfg.wheelSensors >= 2 || s == (int)cfg.singleWheelSide;
    counter[s].setIgnoreMs(cfg.pulseIgnoreMs);
    if (configured[s]) pinMode(kWheel[s], WHEEL_PIN_PULLUP ? INPUT_PULLUP : INPUT);
    hx[s].begin(kDt[s], kSck[s], HX_GAIN);
  }
  attachCounting();
}

uint64_t nowMs() { return (uint64_t)(esp_timer_get_time() / 1000LL); }

bool wheelConfigured(wl::Side s) { return configured[s]; }

void loadPower(bool on) {
  for (int s = 0; s < 2; s++) {
    if (on) hx[s].power_up();       // SCK low
    else hx[s].power_down();        // SCK low, then high and left high: the HX711 powers down
  }
}

bool loadReady(wl::Side s) { return hx[s].is_ready(); }

// Only called after loadReady(), so it does not wait.
int32_t loadRead(wl::Side s) { return (int32_t)hx[s].read(); }

uint32_t takeWheelCount(wl::Side s) {
  portENTER_CRITICAL(&counterLock);
  uint32_t n = counter[s].take();
  portEXIT_CRITICAL(&counterLock);
  return n;
}

uint32_t wheelTotal(wl::Side s) { return counter[s].total(); }

bool wheelLevel(wl::Side s) { return digitalRead(kWheel[s]) == HIGH; }

wl::WakeCause lightSleep(const wl::SleepPlan& plan) {
  wl::WakeCause cause;
  cause.wheel[0] = cause.wheel[1] = false;
  Serial.flush();

  // Wake when a wheel pin reaches the level the logic asked for (the opposite of its level now).
  // The counting interrupt is taken off first: a level-type interrupt left enabled would fire over
  // and over while the pin sits at that level.
  for (int s = 0; s < 2; s++) {
    if (!configured[s]) continue;
    detachInterrupt(digitalPinToInterrupt(kWheel[s]));
    if (!plan.wakeOnWheel[s]) continue;
    gpio_wakeup_enable((gpio_num_t)kWheel[s], plan.wakeLevel[s] ? GPIO_INTR_HIGH_LEVEL : GPIO_INTR_LOW_LEVEL);
  }
  esp_sleep_enable_gpio_wakeup();
  esp_sleep_enable_timer_wakeup((uint64_t)plan.ms * 1000ULL);

  // HX711 SCK must stay high to stay powered down: hold both pins through the sleep.
  for (int s = 0; s < 2; s++) gpio_hold_en((gpio_num_t)kSck[s]);

  esp_light_sleep_start();

  for (int s = 0; s < 2; s++) gpio_hold_dis((gpio_num_t)kSck[s]);

  bool byPin = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_GPIO;
  for (int s = 0; s < 2; s++) {
    if (!plan.wakeOnWheel[s] || !configured[s]) continue;
    if (byPin && wheelLevel((wl::Side)s) == plan.wakeLevel[s]) cause.wheel[s] = true;
    gpio_wakeup_disable((gpio_num_t)kWheel[s]);
  }
  // If the pin woke us but has already moved on, it was still a wheel.
  if (byPin && !cause.wheel[0] && !cause.wheel[1]) {
    for (int s = 0; s < 2; s++) cause.wheel[s] = plan.wakeOnWheel[s] && configured[s];
  }
  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);

  // Setting the wake level replaced the interrupt type on those pins: put counting back.
  // Anything latched while the pin was a wake source is cleared first, so the waking pulse is not
  // counted here as well as by the logic (wl::wakeEdgeIsCount).
  for (int s = 0; s < 2; s++) {
    if (configured[s]) GPIO.status_w1tc = (1UL << kWheel[s]);   // both wheel pins are below 32
  }
  attachCounting();
  return cause;
}

}  // namespace board
