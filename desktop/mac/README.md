# Rin Desktop (macOS)

Say **"Hai Rin"** and Rin wakes up on your Mac. A glowing orb appears at the bottom of the screen,
you talk, and she answers with her voice. She can also act on the Mac: open apps and links, read
what is on screen, click, type, write messages, control music, and run your Shortcuts. Her brain
stays the Rin you already have: the same memory, schedule, past-chat archive and nightly
self-learning, because the app joins the same live voice call as the web app.

```
"Hai Rin, buka WhatsApp"                 → opens WhatsApp
"Hai Rin, ingetin aku meeting jam 3"     → creates a reminder in Rin's planner
"Hai Rin, ketik: rapat diundur ke Senin" → types into the focused field
"Hai Rin, kirim WA ke Budi: aku telat"   → writes the draft, reads it back, sends only after "kirim"
"makasih Rin"                            → ends the call
```

Shortcut: **⌃⌥R** starts or ends a call (also works when the wake word is off).

## Install

Requirements: Apple silicon, macOS 14+, Xcode Command Line Tools (`xcode-select --install`).

```bash
cd desktop/mac
./scripts/build-app.sh --install   # builds Rin.app, copies it to ~/Applications and opens it
```

On first launch:

1. **Kunci akses Rin**: paste your `RIN_ACCESS_KEY`, the same key as in Cockpit. It is stored in
   the Keychain. Without it Rin still talks, but she cannot touch the Mac or open your archive.
2. Allow **Microphone** and **Speech Recognition** when macOS asks.
3. Allow **Accessibility** in System Settings → Privacy & Security → Accessibility (menu: "Izin
   Accessibility…"). This lets Rin read the screen, click and type.

The app is signed ad hoc. After a rebuild, macOS may ask for the permissions again; for
Accessibility, remove Rin from the list and add it again.

## How it works

- **Wake word**: Apple's on-device speech recognition (Indonesian if the Mac has the on-device
  model, otherwise English "Hi/Hey Rin"). No audio leaves the Mac while it waits. The last 1.6 s
  of audio before the wake word is sent with the call, so "Hai Rin, buka WhatsApp" works in one breath.
- **Call**: `wss://<worker>/ws/live/mac-desktop?device=mac` with header `X-Rin-Key`. The Worker
  relays it to Gemini Live (16 kHz PCM16 in, 24 kHz out). During calls, echo cancellation is on, so
  you can talk over Rin.
- **Hands**: for the owner, the Worker adds device tools to the call (`frontend/worker/device.ts`).
  Gemini's calls to them come to this app as `device_action`, and the result goes back as
  `device_result`. Screen reading uses the Accessibility tree (no screenshots, no Screen Recording).
- **Ending**: the call ends after about 12 s of quiet, on "makasih / udah / stop", or with ⌃⌥R.

## Safety

- Messages are never sent on Rin's own. `compose_message` only types a draft. The Worker refuses
  `press_send` unless a draft exists and your latest words say to send it ("kirim", "ya", "gas", and
  not "jangan" / "tunggu"). The app also blocks Enter in chat apps outside `press_send`.
- Device tools exist only in calls that present the owner key.

## Testing from a terminal

```bash
swift build
# one action
.build/debug/RinDesktop --action open_app '{"name":"Calculator"}'
# a text-only call through the real brain (local Worker or production)
RIN_SERVER=http://localhost:8799 RIN_KEY=... .build/debug/RinDesktop --text "bukain Calculator dong"
# render the overlay states to PNG
.build/debug/RinDesktop --snapshot /tmp
```
