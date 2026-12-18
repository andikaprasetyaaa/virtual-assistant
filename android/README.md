# Rin for Android

Say **"Hai Rin"** and Rin wakes up on your phone. A glowing pop-up appears at the top of the
screen, over any app; you talk and she answers with her voice. She can also use the phone: open
apps and links, read what is on screen, tap, type, write WhatsApp, Telegram and SMS messages, and
control music and volume. Her brain is the same Rin as on the web and the Mac (same memory,
schedule, past-chat archive and nightly self-learning), because the app joins the same live voice
call (`/ws/live/android-phone?device=android`).

```
"Hai Rin, bukain WhatsApp"                 → opens WhatsApp
"Hai Rin, ingetin aku meeting jam 3"       → creates a reminder in Rin's planner
"Hai Rin, kirim WA ke Budi: aku telat"     → finds Budi in your contacts, types the draft,
                                             reads it back, and sends only after "kirim"
"Hai Rin, putar musik, kecilin volumenya"  → media keys and volume
"makasih Rin"                              → ends the call
```

Other ways to call her: the **Panggil Rin** button in the app or the notification, the **Rin**
tile in Quick Settings, the app shortcut (long-press the icon), or long-press power/home once Rin
is the default digital assistant.

## Build and install

Requirements: JDK 17 and the Android SDK (platform 35). On this Mac they are in
`~/Library/Java/JavaVirtualMachines/temurin-17.jdk` and `~/Library/Android/sdk`.

```bash
cd android
export JAVA_HOME=~/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
./gradlew assembleDebug            # → app/build/outputs/apk/debug/app-debug.apk
```

Install it on the phone in one of two ways:

- **USB:** turn on Developer options → USB debugging, plug in the phone and run
  `~/Library/Android/sdk/platform-tools/adb install -r app/build/outputs/apk/debug/app-debug.apk`.
- **File:** send the APK to the phone (Google Drive, Telegram "Saved Messages", cable), open it,
  and allow "Install unknown apps" for the app you opened it from.

The APK is signed with this Mac's debug key, so later builds install over the old one and keep
the settings. A build from another computer must uninstall the old app first.

## First run

Open **Rin** and go down the list:

1. **Kunci akses Rin:** paste your `RIN_ACCESS_KEY` (the same key as in Cockpit). It is encrypted
   with a key that never leaves the phone's Keystore. Without it Rin still talks, but she cannot
   use the phone or your archive.
2. **Mikrofon**, **Notifikasi**, **Kontak** (for "kirim WA ke Budi"): allow.
3. **Tangan Rin (Aksesibilitas):** turn on "Tangan Rin". On Android 13+ a sideloaded app's
   switch is greyed out at first: open **Info aplikasi → ⋮ → Izinkan setelan terbatas**, then
   try again.
4. **Tampil di atas aplikasi lain:** optional; the pop-up uses it when Tangan Rin is off.
5. **Baterai tanpa batas:** so the phone does not kill Rin in the background. On Xiaomi, Oppo,
   Vivo and Samsung also allow **Autostart** / "Jangan optimalkan" in the phone's own settings.
6. **Asisten bawaan:** optional; pick Rin under "Aplikasi asisten digital" to call her with a
   long press on power or home.
7. **"Hai Rin":** tap *Unduh pendengar "Hai Rin"* once (41 MB, checked by SHA-256).

After a restart, Android does not let any app open the microphone by itself; Rin shows a
notification, and one tap turns "Hai Rin" back on.

## How it works

| Piece | File |
| --- | --- |
| "Hai Rin", offline: Vosk small English model with a two-phrase grammar (`hi rin` or anything else). No audio leaves the phone before it fires; the 1.6 s after it go to the call, so "Hai Rin, buka WhatsApp" works in one breath. | `WakeWord.kt` |
| One microphone: 16 kHz PCM; in calls echo cancellation, communication mode on the loudspeaker (or a headset), music ducked; Rin's 24 kHz voice | `AudioIO.kt` |
| Live call over the Worker's WebSocket, `X-Rin-Key` header, `device_action` / `device_result` | `LiveClient.kt` |
| Foreground service (microphone) that conducts it all; ends after a quiet moment or "makasih" | `RinService.kt` |
| Screen reading, taps, typing, system keys | `RinAccessibility.kt` |
| The tools: apps (by name, Indonesian or English), links, keys, WhatsApp / Telegram / SMS drafts, Send, media | `DeviceActions.kt` |
| The pop-up orb | `Orb.kt` |
| Assistant button, Quick Settings tile, boot notification, adb test hook | `Entry.kt` |
| Setup screen | `MainActivity.kt` |

**Messages are never sent on Rin's own say-so.** `compose_message` only prepares the draft (a
WhatsApp `api.whatsapp.com/send` link with the text, Telegram via `tg://resolve`, or an `smsto:`
draft). `press_send` taps Send only if the Worker saw a confirming word ("kirim", "ya", "gas")
without a denial in your latest words, the draft is less than five minutes old, and the chat app
is still in front. Enter is refused in chat apps.

## Testing on the emulator

`TestReceiver` answers only to adb (it requires `android.permission.DUMP`):

```bash
adb shell am broadcast -a id.rin.android.TEST -n id.rin.android/.TestReceiver \
  --es server http://10.0.2.2:8799 --es key "$RIN_ACCESS_KEY"     # point at a local wrangler dev
adb shell am start -n id.rin.android/.AssistActivity              # start a call
adb shell am broadcast -a id.rin.android.TEST -n id.rin.android/.TestReceiver \
  --es text "'bukain kalender dong'"                               # type a turn (note the inner quotes)
adb shell am broadcast -a id.rin.android.TEST -n id.rin.android/.TestReceiver --ez download true
adb shell am broadcast -a id.rin.android.TEST -n id.rin.android/.TestReceiver --es wav hai-rin.wav
```

`wav` plays a 16 kHz mono WAV from `/sdcard/Android/data/id.rin.android/files/` into the
"Hai Rin" listener. Cleartext HTTP is allowed only to `10.0.2.2`, `localhost` and `127.0.0.1`.

The app shows what it does under **Catatan**, and in logcat with the tag `Rin`.
