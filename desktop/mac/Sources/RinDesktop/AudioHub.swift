import AVFoundation
import Foundation

/// One audio engine for everything: the mic feeds the wake word (raw buffers) and the live call
/// (16 kHz mono PCM16), and Rin's voice (24 kHz PCM16 from Gemini Live) plays through it.
///
/// During a call the engine runs with Apple's voice processing (echo cancellation), so Rin does
/// not hear herself and Andika can talk over her. If the Mac refuses it, the mic is muted while
/// Rin speaks instead (`halfDuplex`).
final class AudioHub {
    static let shared = AudioHub()

    /// Raw mic buffers, on the audio thread (wake word).
    var onMicBuffer: ((AVAudioPCMBuffer) -> Void)?
    /// 16 kHz mono PCM16 little-endian chunks, on the audio thread (live call).
    var onPCM16: ((Data) -> Void)?
    /// Mic level 0…1, on the audio thread.
    var onMicLevel: ((Float) -> Void)?
    /// Rin's voice level 0…1 when a chunk is queued, on the main thread.
    var onVoiceLevel: ((Float) -> Void)?
    /// Rin finished speaking everything queued, on the main thread.
    var onPlaybackIdle: (() -> Void)?

    private(set) var running = false
    private(set) var voiceProcessing = false
    var halfDuplex: Bool { running && !voiceProcessing }

    private var engine = AVAudioEngine()
    private var player = AVAudioPlayerNode()
    private var converter: AVAudioConverter?
    private let sendFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

    private let stateLock = NSLock()
    private var queuedBuffers = 0
    private var preroll = Data()
    private let prerollBytes = 16_000 * 2 * 2 // 2 s of 16 kHz PCM16

    var isSpeaking: Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return queuedBuffers > 0
    }

    /// The last ~2 s of mic audio, so the words right after "Hai Rin" reach the call too.
    func takePreroll(seconds: Double) -> Data {
        stateLock.lock(); defer { stateLock.unlock() }
        let bytes = min(preroll.count, Int(seconds * 16_000) * 2)
        return preroll.suffix(bytes)
    }

    static func requestMicAccess(_ done: @escaping (Bool) -> Void) {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: done(true)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async { done(ok) } }
        default: done(false)
        }
    }

    /// (Re)starts the engine; `voiceProcessing` is used for calls and off while waiting for "Hai Rin"
    /// (it would duck the Mac's other audio all day).
    func start(voiceProcessing wantVP: Bool) throws {
        if running && wantVP == voiceProcessing { return }
        stop()
        engine = AVAudioEngine()
        player = AVAudioPlayerNode()
        let input = engine.inputNode
        voiceProcessing = false
        if wantVP {
            do {
                try input.setVoiceProcessingEnabled(true)
                if #available(macOS 14.0, *) {
                    input.voiceProcessingOtherAudioDuckingConfiguration =
                        AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: true, duckingLevel: .min)
                }
                voiceProcessing = true
            } catch {
                NSLog("Rin: voice processing unavailable (\(error.localizedDescription)); muting mic while Rin speaks")
            }
        }
        let inFormat = input.outputFormat(forBus: 0)
        guard inFormat.sampleRate > 0, inFormat.channelCount > 0 else {
            throw NSError(domain: "Rin", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone input"])
        }
        converter = AVAudioConverter(from: inFormat, to: sendFormat)
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: playFormat)
        input.installTap(onBus: 0, bufferSize: 2048, format: inFormat) { [weak self] buffer, _ in
            self?.handleMic(buffer)
        }
        engine.prepare()
        try engine.start()
        player.play()
        running = true
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        running = false
        stateLock.lock(); queuedBuffers = 0; stateLock.unlock()
    }

    // MARK: Mic

    private func handleMic(_ buffer: AVAudioPCMBuffer) {
        onMicLevel?(Self.level(buffer))
        onMicBuffer?(buffer)
        guard let converter else { return }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * sendFormat.sampleRate / buffer.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: sendFormat, frameCapacity: capacity) else { return }
        var fed = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData else { return }
        let data = Data(bytes: samples[0], count: Int(out.frameLength) * 2)
        stateLock.lock()
        preroll.append(data)
        if preroll.count > prerollBytes { preroll.removeFirst(preroll.count - prerollBytes) }
        stateLock.unlock()
        onPCM16?(data)
    }

    private static func level(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let ch = buffer.floatChannelData, buffer.frameLength > 0 else { return 0 }
        let n = Int(buffer.frameLength)
        var sum: Float = 0
        for i in 0..<n { sum += ch[0][i] * ch[0][i] }
        return min(1, sqrt(sum / Float(n)) * 6)
    }

    // MARK: Rin's voice

    func play(pcm16 data: Data, sampleRate: Double) {
        guard running, data.count >= 2 else { return }
        if abs(sampleRate - playFormat.sampleRate) > 1 {
            NSLog("Rin: unexpected voice sample rate \(sampleRate), playing at 24 kHz")
        }
        let frames = data.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(frames)),
              let dst = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(frames)
        var sum: Float = 0
        data.withUnsafeBytes { raw in
            let src = raw.bindMemory(to: Int16.self)
            for i in 0..<frames {
                let v = Float(Int16(littleEndian: src[i])) / 32_768
                dst[i] = v
                sum += v * v
            }
        }
        onVoiceLevel?(min(1, sqrt(sum / Float(frames)) * 5))
        stateLock.lock(); queuedBuffers += 1; stateLock.unlock()
        player.scheduleBuffer(buffer) { [weak self] in
            guard let self else { return }
            self.stateLock.lock()
            self.queuedBuffers = max(0, self.queuedBuffers - 1)
            let idle = self.queuedBuffers == 0
            self.stateLock.unlock()
            if idle { DispatchQueue.main.async { self.onPlaybackIdle?() } }
        }
        if !player.isPlaying { player.play() }
    }

    /// Andika talked over Rin: drop what she was about to say.
    func stopPlayback() {
        stateLock.lock(); queuedBuffers = 0; stateLock.unlock()
        player.stop()
        if running { player.play() }
    }
}
