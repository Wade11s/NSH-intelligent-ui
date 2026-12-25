# iOS Simulator & Android Emulator Verification (IU-044)

Issue: #31 (IU-044: iOS / Android device verification; originally deferred) ·
Scope: real simulator/emulator runs of the lab app and `nsh test` mobile
targets, plus handoff notes for physical devices and unverified paths.
Platforms: iOS Simulator (iOS 27.0) and Android Emulator (API 36, arm64).

## Result summary

| Platform | Result | Tests | App run | Screenshot |
|---|---|---|---|---|
| iOS Simulator (iPhone 18 Pro, iOS 27.0) | **PASS** | 2/2 `mobile.test.tsx`, 1/1 `App.test.tsx` | `nsh package --target ios-simulator --run` launched | `docs/qa/screens/mobile-ios-app.png` (187,351 B, 1206×2622) |
| Android Emulator (`iui_pixel`, API 36, `arm64-v8a`) | **PASS** | 2/2 `mobile.test.tsx`, 1/1 `App.test.tsx` | `nsh run App.tsx --target android` launched | `docs/qa/screens/mobile-android-app.png` (128,449 B, 1080×2400) |

Repeatable script: `bash scripts/mobile-verify.sh` → **exit 0** (wall time
1m57s on the warm run). Logs and raw screenshots are written to
`lab-artifacts/mobile/` (gitignored).

## Environment

| Item | Value |
|---|---|
| OS / CPU | macOS 27.3, Apple Silicon (`arm64`) |
| NSH | `nsh 0.10.1 (b799cb0)` |
| NSH components | `android`, `ios`, `web`, `macos-linker` installed; `android-symbols`, `gpui`, `tui` not installed |
| Xcode | Xcode 27.0, Build version 27A266a |
| iOS runtime | `iOS 27.0 (27.0 - 24A434) - com.apple.CoreSimulator.SimRuntime.iOS-27-0` |
| iOS device | `iPhone 18 Pro` UDID `E736CEFD-2730-4D28-BA38-0D2E2A38572B` (newest available iPhone; script picks dynamically unless `IOS_DEVICE` is set) |
| Android SDK | `ANDROID_HOME=/opt/homebrew/share/android-commandlinetools` |
| Android packages | `platform-tools` (adb 1.0.41 / 37.0.3), `emulator` 37.3.10.0, `platforms;android-35`, `platforms;android-36`, `build-tools;36.0.0`, `ndk;28.2.13676358`, `system-images;android-36;google_apis;arm64-v8a` |
| Android AVD | `iui_pixel` (API 36, ABI `arm64-v8a`, 1080×2400 @ 420 dpi) |
| Java | OpenJDK 27.0.1.1 (`JAVA_HOME=/opt/homebrew/opt/openjdk`) |
| Rust targets | `aarch64-apple-darwin`, `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android` |

Provisioning note: `nsh test --target android` required
`platforms;android-35/android.jar`, which was not in the initial SDK (only
`android-36` was). Installed with:

```sh
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$JAVA_HOME/bin:$PATH"
yes | sdkmanager --licenses
sdkmanager "platforms;android-35"
```

Before that install, Android failed verbatim with:

```text
error /opt/homebrew/share/android-commandlinetools/platforms/android-35/android.jar missing: install it with `sdkmanager "platforms;android-35"` (`"platforms;android-35.0"` in SDKs that name it so, as they do API level 37)
```

## What was verified

### 1. iOS Simulator (iOS 27.0, iPhone 18 Pro)

Booted the simulator (`xcrun simctl boot E736CEFD-2730-4D28-BA38-0D2E2A38572B`,
`xcrun simctl bootstatus ... -b`). First cold boot of this simulator took
~1m34s (data migration); warm boots finish in seconds.

Mobile smoke + existing lab skeleton test:

```sh
cd lab
nsh test mobile.test.tsx --target ios --device E736CEFD-2730-4D28-BA38-0D2E2A38572B
nsh test App.test.tsx --target ios --device E736CEFD-2730-4D28-BA38-0D2E2A38572B
```

Raw output (`lab-artifacts/mobile/ios-test-mobile.log`):

```text
Installing the development host in the simulator…
✓ Mobile.test.tsx › mobile smoke renders default built-ins with 44pt touch targets (2.5s)
✓ Mobile.test.tsx › mobile smoke handles touch press, drag and text input (6.2s)
✓ 2 tests: 2 passed, 0 failed (40.0s)
```

Raw output (`lab-artifacts/mobile/ios-test-app.log`):

```text
✓ App.test.tsx › lab skeleton boots (2.6s)
✓ 1 test: 1 passed, 0 failed (4.5s)
```

Lab app packaged for the simulator and launched:

```sh
nsh package lab/App.tsx --target ios-simulator --run \
  --device E736CEFD-2730-4D28-BA38-0D2E2A38572B \
  --out /tmp/iui-mobile-ios-pkg
xcrun simctl io E736CEFD-2730-4D28-BA38-0D2E2A38572B screenshot /tmp/ios-app.png
```

Raw output (`lab-artifacts/mobile/ios-package.log`):

```text
✓ Built lab/App.tsx (350.0 KB js, 376.2 KB bytecode, 239ms)
warn the app's own runner did not build, so it has the prebuilt one, with every native feature: building the release runner for the iOS simulator failed
✓ Packaged /tmp/iui-mobile-ios-pkg/Intelligent UI Lab.app
✓ Launched io.github.wade11s.intelligentuilab in the simulator (1.0s)
```

The warning means NSH fell back to its prebuilt iOS simulator runner; the
packaged app installed and launched, and the screenshot shows the lab host UI.

### 2. Android Emulator (`iui_pixel`, API 36)

Started headless with software GPU:

```sh
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$JAVA_HOME/bin:$PATH"
$ANDROID_HOME/emulator/emulator -avd iui_pixel \
  -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect
```

`emulator -accel-check` reported `Hypervisor.Framework OS X Version 27.3`
(acceleration available). First boot took ~99s; a later boot completed in
17s. The script waits for both `sys.boot_completed=1` and
`adb shell service check package` returning `found` before installing.

Mobile smoke + existing lab skeleton test:

```sh
cd lab
nsh test mobile.test.tsx --target android --device emulator-5554
nsh test App.test.tsx --target android --device emulator-5554
```

Raw output (`lab-artifacts/mobile/android-test-mobile.log`):

```text
✓ Mobile.test.tsx › mobile smoke renders default built-ins with 44pt touch targets (3.1s)
✓ Mobile.test.tsx › mobile smoke handles touch press, drag and text input (8.8s)
✓ 2 tests: 2 passed, 0 failed (12.7s)
```

Raw output (`lab-artifacts/mobile/android-test-app.log`):

```text
✓ App.test.tsx › lab skeleton boots (8.2s)
✓ 1 test: 1 passed, 0 failed (8.3s)
```

Lab app launched in the dev Android host and captured:

```sh
cd lab
nsh run App.tsx --target android --device emulator-5554 --port 8799 &
adb -s emulator-5554 exec-out screencap -p > /tmp/android-app.png
```

Raw output (`lab-artifacts/mobile/android-run.log`):

```text
✓ Built App.tsx (773.0 KB js, 514.7 KB bytecode, 202ms)
• Android Emulator (sdk_gphone64_arm64) connected, build 1
```

The script verifies `dumpsys window` reports `mCurrentFocus` on
`io.github.wade11s.intelligentuilab` before taking the screenshot. On an
emulator it started itself, it sets `settings put global hide_error_dialogs 1`
(and `svc power stayon true`) so a first-boot system ANR dialog does not cover
the app; those global settings are never applied to a pre-existing/shared
device reused via `ANDROID_SERIAL`.

## Mobile smoke harness

- `lab/mobile-smoke.tsx` — compact phone-sized screen using only
  `IntelligentAnswer`'s default built-ins: `Slider`, `Switch`, `Button`,
  `Input`, plus a `StatusStrip` showing store values.
- `lab/mobile.test.tsx` — two tests:
  1. renders default built-ins, asserts initial state and 44pt touch-target
     geometry where the host exposes layout frames: `Alerts`, `Save`, `Name`
     heights and the `Slider` container around its 20pt thumb, each checked
     independently (unsupported layout queries skip only that control, with
     at least one measured control required);
  2. presses `Switch`, presses `Button` twice, drags `Slider`, and types into
     `Input` through `app.press` / `app.drag` / `app.type`.

The harness passes headless (`nsh test mobile.test.tsx`), on the iOS simulator,
and on the Android emulator. The existing `lab/App.test.tsx` also passes on
both targets.

## Screenshots

| File | Platform | Size | Dimensions |
|---|---|---|---|
| `docs/qa/screens/mobile-ios-app.png` | iOS 27.0 Simulator, packaged lab app | 187,351 B | 1206×2622 |
| `docs/qa/screens/mobile-android-app.png` | Android API 36 emulator, `nsh run` lab app | 128,449 B | 1080×2400 |

Both show the lab host ("Intelligent UI Lab", Protocol iui/1, Gateway/Direct,
model picker, "Start a conversation", Prompt/Send). Full-resolution originals
stay in `lab-artifacts/mobile/`.

## Repeatable script

```sh
cd /private/tmp/iui-wt-31
bash scripts/mobile-verify.sh
```

Result in the recorded run:

```text
==> IU-044 mobile verification (root=/private/tmp/iui-wt-31)
nsh 0.10.1 (b799cb0)
==> iOS: simulator E736CEFD-2730-4D28-BA38-0D2E2A38572B
...
✓ 2 tests: 2 passed, 0 failed (40.0s)
...
✓ 1 test: 1 passed, 0 failed (4.5s)
curated mobile-ios-app.png 187351 bytes 1206 2622
==> Android: device emulator-5554
...
✓ 2 tests: 2 passed, 0 failed (12.7s)
...
✓ 1 test: 1 passed, 0 failed (8.3s)
curated mobile-android-app.png 128449 bytes 1080 2400

==> SUMMARY
iOS: PASS (simulator E736CEFD-2730-4D28-BA38-0D2E2A38572B)
Android: PASS (device emulator-5554)
logs: /private/tmp/iui-wt-31/lab-artifacts/mobile
screens: /private/tmp/iui-wt-31/docs/qa/screens/mobile-*.png
```

Exit code contract: `0` when at least one platform passed and none failed;
`1` when an attempted platform failed; `2` when all platforms were skipped
for missing environment. The script records environment versions to
`lab-artifacts/mobile/env.txt`, boots/shuts down the simulator it started,
starts/stops the emulator it started, stops `nsh run`, and runs
`adb kill-server` in traps only when it started the adb server or the
emulator itself (a pre-existing shared adb server is left running).

Environment overrides: `IOS_DEVICE=<name-or-UDID>`, `ANDROID_AVD=<name>`
(default `iui_pixel`), `ANDROID_SERIAL=<serial>` to reuse an online device.

## Findings and caveats

- **Status bar overlap (observed on both mobile screenshots).** The lab host's
  top row (`Scenarios` / title / `Protocol iui/1` pills) is drawn underneath
  the system status bar on iOS 27 and Android 16; the clock/battery overlap
  the top controls. This is in the existing lab host / NSH mobile layout, not
  in `src/`; it was not changed here (outside IU-044's permitted files).
  Handoff: the lab root should account for safe-area insets on mobile.
- **Android 44pt rounding.** On the 420 dpi emulator (2.625×), a 44dp box is
  115.5px, which Android rounds to 115px = 43.81pt. Measured on
  `mobile-smoke.tsx`: `Alerts` 44.19pt, `Save` 44.19pt, `Name` (Input)
  43.81pt. Headless/iOS report 44pt. The `Slider` label layout is its 20pt
  thumb, so the test measures the 44pt track container around the thumb
  (`>= 43.5` high, `>= 200` wide). `mobile.test.tsx` allows `>= 43.5` when the
  host exposes layout frames, while still failing clearly undersized targets.
  The underlying `min-height: 44` style is unchanged.
- **Transient Android package-manager race on fresh install.** On the very
  first run after a fresh emulator boot, `adb install` returned
  `Failure calling service package: Broken pipe (32)` and the first launch
  returned `Activity class {com.longbridge.nsh.host/com.longbridge.nsh.DevActivity} does not exist`
  while Android's package service was still starting. The script waits for
  `service check package` to report `found` and retries a test once if the log
  contains `Activity class ... does not exist`, `Broken pipe`, or
  `Can't find service: package`. The recorded final run did not need a retry.
- **iOS package runner warning.** `nsh package --target ios-simulator` warned
  that building the release runner failed and used the prebuilt runner. The
  package still built, installed, launched, and rendered; logs are kept.
- **Android release packaging not verified.** `nsh package lab/App.tsx
  --target android` entered `Building libnsh.so for arm64-v8a…` and
  `Compiling nsh-base v0.10.1` and exceeded a 10-minute timeout on this
  machine; it was not required for `nsh test --target android` or
  `nsh run --target android`, which use the prebuilt development host.
  Handoff: run Android packaging on a machine/time budget that can finish the
  first NDK/nsh-base compile, then verify the APK install and signing.
- **Software rendering.** The emulator runs with `-gpu swiftshader_indirect`
  and `-no-window`; screenshots and input are real Android host input, but
  frame rate/GPU behavior is not representative of a hardware device.
- **Timing.** First iOS simulator boot was ~1m34s; first Android emulator boot
  ~99s (17s warm). First iOS dev-host install was ~1m35s; later runs are
  cached. Do not use very short timeouts in CI.

## Not verified / handoff notes for later

- **Physical iPhone / iPad:** requires an Apple Developer signing identity
  and a provisioning profile listing the device. Use:
  `nsh test ... --target ios --device <name-or-UDID> --sign "Apple Development: ..." --profile <file.mobileprovision>`
  (device UDID from `xcrun devicectl list devices`). `nsh package --target ios
  --sign ... --profile ...` produces the device `.ipa`. Not tested here (no
  signing identity/device).
- **Physical Android device:** enable USB debugging, confirm `adb devices`
  shows `device`, then pass `--device <serial>` to `nsh test` / `nsh run` or
  `nsh package --target android --run --device <serial>`. `nsh` sets up
  `adb reverse` for the dev server; a physical device on Wi-Fi needs the dev
  server reachable (LAN URL printed by `nsh run`). Not tested here.
- **Android release APK/AAB + keystore:** use `nsh package lab/App.tsx
  --target android --format apk|aab --keystore ... --key-alias ...` with
  `NSH_KEYSTORE_PASSWORD` server-side; verify on a real device. Not tested.
- **iOS device packaging and App Store path:** unsigned `.app` without
  `--sign` is simulator-only; device `.ipa` and App Store/TestFlight require
  signing/provisioning and were not tested.
- **Hardware/OS paths not exercised:** real touch gestures/scroll physics,
  soft keyboard/IME composition, rotation, dark mode on device, safe-area
  insets, push/background behavior, physical camera/storage, and real network
  access to the gateway from a device. The mobile smoke test covers basic
  render + press/drag/type only.
- **Android x86_64 / other ABI:** this emulator is `arm64-v8a` (arm64 host
  translation naming used by this NSH/Android image); x86_64 emulator images
  and `armeabi-v7a` ABIs were not exercised.
- **CI:** simulators/emulators require macOS with Xcode + Android SDK/AVD;
  `scripts/mobile-verify.sh` is intended for local/self-hosted runners, not
  the headless `dev-check.sh` gate.

## Files added/changed by IU-044

- `scripts/mobile-verify.sh` (new)
- `lab/mobile-smoke.tsx`, `lab/mobile.test.tsx` (new)
- `docs/qa/mobile.md` (new)
- `docs/qa/screens/mobile-ios-app.png`,
  `docs/qa/screens/mobile-android-app.png` (new)

No files under `src/`, `server/`, `lab/app/`, `lab/nsh.json`,
`lab/nsh.restricted.json`, `scripts/dev-check.sh`, `.github/`, or
`docs/SPEC.md` were modified.
