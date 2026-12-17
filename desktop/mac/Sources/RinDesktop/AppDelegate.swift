import AppKit
import AVFoundation

/// The conductor: waits for "Hai Rin" (or ⌃⌥R), opens a live call with Rin, streams the mic,
/// plays her voice, runs the Mac actions she asks for, and ends the call after a quiet moment
/// or when Andika says "makasih" / "udah".
final class AppDelegate: NSObject, NSApplicationDelegate, LiveSessionDelegate {
    private enum Phase { case idle, connecting, live }
    private enum MicMode { case off, buffer, stream }

    private var statusItem: NSStatusItem!
    private let statusLine = NSMenuItem(title: "Menyiapkan…", action: nil, keyEquivalent: "")
    private let wakeItem = NSMenuItem(title: "Dengarkan \"Hai Rin\"", action: #selector(toggleWake), keyEquivalent: "")
    private let overlay = OverlayWindow()
    private let wake = WakeWord()
    private let audio = AudioHub.shared
    private let hotkey = Hotkey()

    private var session: LiveSession?
    private var phase: Phase = .idle
    private var micReady = false
    private var wakeStatus = ""
    private var idleTimer: Timer?
    private var endAfterSpeaking = false

    // Touched from the audio thread, guarded by micLock.
    private let micLock = NSLock()
    private var micMode: MicMode = .off
    private var pendingAudio = Data()
    private var outBuffer = Data()

    private static let endPhrase = try! NSRegularExpression(
        pattern: #"^\s*(udah|sudah|makasih|terima ?kasih|thanks|thank you|stop|bye|dadah|cukup|oke makasih)\b"#,
        options: [.caseInsensitive])

    // MARK: Launch

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenu()
        hotkey.register { [weak self] in self?.toggleCall() }
        wake.onWake = { [weak self] in self?.startCall(byWake: true) }
        audio.onMicBuffer = { [weak self] buffer in self?.wake.append(buffer) }
        audio.onPCM16 = { [weak self] data in self?.micChunk(data) }
        audio.onMicLevel = { [weak self] level in
            DispatchQueue.main.async {
                guard let self, self.phase != .idle, self.overlay.model.state == .listening else { return }
                self.overlay.model.level = CGFloat(level)
            }
        }
        audio.onVoiceLevel = { [weak self] level in self?.overlay.model.level = CGFloat(level) }
        audio.onPlaybackIdle = { [weak self] in self?.rinFinishedSpeaking() }

        AudioHub.requestMicAccess { [weak self] ok in
            guard let self else { return }
            self.micReady = ok
            guard ok else {
                self.setStatus("Izin mikrofon ditolak: System Settings → Privacy & Security → Microphone")
                return
            }
            self.wake.prepare { message in
                self.wakeStatus = message
                self.enterIdle()
            }
        }
        if Config.ownerKey == nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.askKey() }
        }
        if !ScreenReader.trusted { ScreenReader.requestTrust() }
    }

    private func setupMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: "Rin")
        let menu = NSMenu()
        statusLine.isEnabled = false
        menu.addItem(statusLine)
        menu.addItem(.separator())
        let call = NSMenuItem(title: "Panggil Rin (⌃⌥R)", action: #selector(toggleCall), keyEquivalent: "")
        call.target = self
        menu.addItem(call)
        wakeItem.target = self
        wakeItem.state = Config.wakeWordEnabled ? .on : .off
        menu.addItem(wakeItem)
        menu.addItem(.separator())
        for (title, action) in [("Kunci akses Rin…", #selector(askKey)), ("Server Rin…", #selector(askServer)),
                                ("Izin Accessibility…", #selector(openAccessibility))] {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Keluar dari Rin", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        statusItem.menu = menu
    }

    private func setStatus(_ text: String) {
        statusLine.title = text
        statusItem.button?.toolTip = "Rin — \(text)"
    }

    // MARK: Waiting for "Hai Rin"

    private func enterIdle() {
        phase = .idle
        statusItem.button?.image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: "Rin")
        guard micReady else { return }
        if Config.wakeWordEnabled && wake.available {
            do {
                try audio.start(voiceProcessing: false)
                wake.start()
                setStatus(wakeStatus)
            } catch {
                setStatus("Mikrofon tidak bisa dibuka: \(error.localizedDescription)")
            }
        } else {
            wake.stop()
            audio.stop() // no open mic while nobody is listening for "Hai Rin"
            setStatus(Config.wakeWordEnabled ? wakeStatus : "Panggil Rin dengan ⌃⌥R")
        }
    }

    @objc private func toggleWake() {
        Config.wakeWordEnabled.toggle()
        wakeItem.state = Config.wakeWordEnabled ? .on : .off
        if phase == .idle { enterIdle() }
    }

    @objc private func toggleCall() {
        if phase == .idle { startCall(byWake: false) } else { endCall() }
    }

    // MARK: A call

    private func startCall(byWake: Bool) {
        guard phase == .idle else { return }
        guard micReady else { setStatus("Rin butuh izin mikrofon"); return }
        phase = .connecting
        wake.stop()
        // The words right after "Hai Rin" are in the pre-roll, so one breath is enough.
        let preroll = byWake ? audio.takePreroll(seconds: 1.6) : Data()
        do {
            try audio.start(voiceProcessing: true)
        } catch {
            phase = .idle
            setStatus("Mikrofon tidak bisa dibuka: \(error.localizedDescription)")
            return
        }
        micLock.lock()
        pendingAudio = preroll
        outBuffer = Data()
        micMode = .buffer
        micLock.unlock()

        NSSound(named: "Tink")?.play()
        statusItem.button?.image = NSImage(systemSymbolName: "waveform", accessibilityDescription: "Rin aktif")
        let m = overlay.model
        m.state = .listening
        m.status = "Hai! Aku dengar…"
        m.userText = ""
        m.rinText = ""
        overlay.show()

        let live = LiveSession()
        live.delegate = self
        session = live
        live.connect()
        resetIdleTimer(25)
    }

    /// Mic audio, from the audio thread: held while connecting, then sent in ~100 ms chunks.
    private func micChunk(_ data: Data) {
        var toSend: Data?
        micLock.lock()
        switch micMode {
        case .off: break
        case .buffer:
            pendingAudio.append(data)
            let cap = 16_000 * 2 * 10
            if pendingAudio.count > cap { pendingAudio.removeFirst(pendingAudio.count - cap) }
        case .stream:
            outBuffer.append(data)
            if outBuffer.count >= 3_200 {
                toSend = outBuffer
                outBuffer = Data()
            }
        }
        micLock.unlock()
        // Without echo cancellation, keep the mic shut while Rin speaks so she does not hear herself.
        if let toSend, !(audio.halfDuplex && audio.isSpeaking) { session?.sendAudio(toSend) }
    }

    private func endCall(message: String? = nil) {
        guard phase != .idle else { return }
        idleTimer?.invalidate()
        endAfterSpeaking = false
        micLock.lock()
        micMode = .off
        pendingAudio = Data()
        outBuffer = Data()
        micLock.unlock()
        session?.delegate = nil
        session?.close()
        session = nil
        audio.stopPlayback()
        if let message {
            overlay.model.state = .error
            overlay.model.status = message
            overlay.hide(after: 3.5)
        } else {
            overlay.hide(after: 0.5)
        }
        NSSound(named: "Pop")?.play()
        phase = .idle
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
            guard let self, self.phase == .idle else { return }
            self.enterIdle()
        }
    }

    private func resetIdleTimer(_ seconds: TimeInterval) {
        idleTimer?.invalidate()
        idleTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            guard let self else { return }
            if self.phase == .connecting {
                self.endCall(message: "Rin tidak menjawab, coba lagi ya")
            } else if self.phase == .live, !self.audio.isSpeaking {
                self.endCall()
            }
        }
    }

    private func rinFinishedSpeaking() {
        guard phase == .live else { return }
        if endAfterSpeaking {
            endCall()
            return
        }
        overlay.model.state = .listening
        overlay.model.status = "Mendengarkan…"
        overlay.model.level = 0
        resetIdleTimer(12)
    }

    // MARK: LiveSessionDelegate

    func liveReady(owner: Bool, device: String?) {
        guard phase == .connecting else { return }
        phase = .live
        micLock.lock()
        let early = pendingAudio
        pendingAudio = Data()
        micMode = .stream
        micLock.unlock()
        var i = 0
        while i < early.count {
            session?.sendAudio(early.subdata(in: i..<min(i + 3_200, early.count)))
            i += 3_200
        }
        overlay.model.status = owner ? "Mendengarkan…" : "Mendengarkan… (tanpa kunci: Rin tidak bisa pegang Mac)"
        setStatus(owner && device == "mac" ? "Sedang ngobrol dengan Rin" : "Ngobrol tanpa akses Mac: isi kunci akses Rin")
        resetIdleTimer(early.isEmpty ? 12 : 15)
    }

    func liveUserText(_ text: String) {
        overlay.model.userText = text
        if overlay.model.state != .acting {
            overlay.model.state = .listening
            overlay.model.status = "Mendengarkan…"
        }
        resetIdleTimer(15)
    }

    func liveAssistantText(_ text: String) {
        overlay.model.rinText = text
    }

    func liveAudio(_ pcm: Data, sampleRate: Double) {
        idleTimer?.invalidate()
        if overlay.model.state != .speaking {
            overlay.model.state = .speaking
            overlay.model.status = "Rin"
        }
        audio.play(pcm16: pcm, sampleRate: sampleRate)
    }

    func liveTurnComplete(user: String, assistant: String) {
        let range = NSRange(user.startIndex..., in: user)
        if Self.endPhrase.firstMatch(in: user, range: range) != nil { endAfterSpeaking = true }
        if !audio.isSpeaking { rinFinishedSpeaking() }
    }

    func liveInterrupted() {
        audio.stopPlayback()
        overlay.model.state = .listening
        overlay.model.status = "Mendengarkan…"
    }

    func liveToolActivity(name: String, args: [String: Any]) {
        idleTimer?.invalidate()
        overlay.model.state = .acting
        overlay.model.status = DeviceActions.describe(name, args)
    }

    func liveDeviceAction(id: String, name: String, args: [String: Any]) {
        idleTimer?.invalidate()
        overlay.model.state = .acting
        overlay.model.status = DeviceActions.describe(name, args)
        DeviceActions.shared.run(name, args) { [weak self] result in
            guard let self, self.phase == .live else { return }
            self.session?.sendResult(id: id, result: result)
            self.overlay.model.state = .thinking
            self.overlay.model.status = "Sebentar…"
            self.resetIdleTimer(20)
        }
    }

    func liveWorkspaceUpdated() {}

    func liveClosed(reason: String) {
        guard phase != .idle else { return }
        endCall(message: reason == "Panggilan selesai" ? nil : reason)
    }

    // MARK: Settings

    @objc private func askKey() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Kunci akses Rin"
        alert.informativeText = "Isi RIN_ACCESS_KEY, yang sama dengan di Cockpit. Dengan kunci ini Rin tahu ini Mac kamu, jadi boleh membuka arsip chat dan memegang Mac. Disimpan di Keychain."
        let field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        alert.accessoryView = field
        alert.addButton(withTitle: "Simpan")
        alert.addButton(withTitle: "Batal")
        alert.window.initialFirstResponder = field
        if alert.runModal() == .alertFirstButtonReturn {
            let key = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            setStatus(Keychain.save(key) ? "Kunci tersimpan" : "Gagal menyimpan kunci")
        }
    }

    @objc private func askServer() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Server Rin"
        alert.informativeText = "Alamat Rin (Cloudflare Worker)."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 380, height: 24))
        field.stringValue = Config.server
        alert.accessoryView = field
        alert.addButton(withTitle: "Simpan")
        alert.addButton(withTitle: "Batal")
        if alert.runModal() == .alertFirstButtonReturn, URL(string: field.stringValue) != nil {
            Config.server = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    @objc private func openAccessibility() {
        ScreenReader.requestTrust()
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }
}
