import AVFoundation
import Foundation
import Speech

/// Listens for "Hai Rin" with Apple's on-device speech recognition: nothing leaves the Mac while
/// waiting. Indonesian is tried first, English second ("Hi Rin" / "Hey Rin"). Recognition tasks
/// are capped at about a minute, so the listener restarts itself.
final class WakeWord {
    var onWake: (() -> Void)?

    private(set) var available = false
    private(set) var localeId = ""
    private(set) var active = false

    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var restartTimer: Timer?
    private var failures = 0
    private let lock = NSLock()

    /// Asks for Speech Recognition access and picks an on-device recognizer.
    func prepare(_ done: @escaping (String) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else {
                    done("Izin Speech Recognition belum diberikan; panggil Rin dengan ⌃⌥R")
                    return
                }
                for id in ["id-ID", "en-US"] {
                    if let r = SFSpeechRecognizer(locale: Locale(identifier: id)), r.supportsOnDeviceRecognition {
                        self.recognizer = r
                        self.localeId = id
                        self.available = true
                        done("Bilang \"Hai Rin\" (\(id), di perangkat)")
                        return
                    }
                }
                done("Pengenal suara on-device belum ada; panggil Rin dengan ⌃⌥R")
            }
        }
    }

    func start() {
        guard available, !active else { return }
        active = true
        failures = 0
        begin()
    }

    func stop() {
        active = false
        restartTimer?.invalidate()
        restartTimer = nil
        lock.lock()
        let oldTask = task, oldRequest = request
        task = nil
        request = nil
        lock.unlock()
        oldRequest?.endAudio()
        oldTask?.cancel()
    }

    /// Mic buffers, from the audio thread.
    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); let r = request; lock.unlock()
        r?.append(buffer)
    }

    private func begin() {
        guard active, let recognizer, recognizer.isAvailable else {
            scheduleRestart(after: 5)
            return
        }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.requiresOnDeviceRecognition = true
        req.shouldReportPartialResults = true
        req.taskHint = .search
        req.contextualStrings = ["Hai Rin", "Hey Rin", "Halo Rin", "Rin"]
        lock.lock(); request = req; lock.unlock()
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let text = result?.bestTranscription.formattedString, Self.matches(text) {
                DispatchQueue.main.async { self.fire() }
                return
            }
            if error != nil || result?.isFinal == true {
                DispatchQueue.main.async {
                    guard self.active else { return }
                    self.failures = error != nil ? self.failures + 1 : 0
                    // Back off when recognition keeps failing (e.g. the on-device model is missing).
                    self.scheduleRestart(after: self.failures == 0 ? 0.1 : min(30, pow(2, Double(self.failures))))
                }
            }
        }
        scheduleRestart(after: 50)
    }

    private func scheduleRestart(after seconds: Double) {
        restartTimer?.invalidate()
        restartTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            guard let self, self.active else { return }
            self.lock.lock()
            let oldTask = self.task, oldRequest = self.request
            self.task = nil
            self.request = nil
            self.lock.unlock()
            oldRequest?.endAudio()
            oldTask?.cancel()
            self.begin()
        }
    }

    private func fire() {
        guard active else { return }
        stop()
        onWake?()
    }

    /// "Hai Rin", "hey rin", "halo, Rin" — also the usual mishearings of "Rin" in English.
    static func matches(_ text: String) -> Bool {
        let pattern = #"\b(hai|hay|hi|hey|halo|hallo|hello|oi|oy|hei)[\s,.!]*(rin|rinn|ryn|rine|reen|ring|ryan|rin's)\b"#
        return text.lowercased().range(of: pattern, options: .regularExpression) != nil
    }
}
