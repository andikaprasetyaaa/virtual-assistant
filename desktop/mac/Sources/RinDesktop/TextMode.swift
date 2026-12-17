import Foundation

/// `RinDesktop --text "buka Calculator" [--text "…"]`: a call without mic or speaker. Sends each
/// text as a turn, runs the Mac actions Rin asks for, prints everything, and exits. For testing
/// the whole path (Worker → Gemini Live → device bridge → this Mac) from a terminal.
final class TextMode: LiveSessionDelegate {
    private var prompts: [String]
    private let session = LiveSession()

    init(prompts: [String]) {
        self.prompts = prompts
    }

    func run() -> Never {
        session.delegate = self
        print("→ connecting to \(Config.liveURL()?.absoluteString ?? "?")")
        session.connect()
        DispatchQueue.main.asyncAfter(deadline: .now() + 120) {
            print("✗ timeout")
            exit(2)
        }
        RunLoop.main.run()
        exit(0)
    }

    private func next() {
        guard !prompts.isEmpty else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.session.close(); exit(0) }
            return
        }
        let text = prompts.removeFirst()
        print("\nANDIKA: \(text)")
        session.sendText(text)
    }

    func liveReady(owner: Bool, device: String?) {
        print("✓ ready (owner=\(owner), device=\(device ?? "none"))")
        next()
    }

    func liveUserText(_ text: String) {}
    func liveAssistantText(_ text: String) {}
    func liveAudio(_ pcm: Data, sampleRate: Double) {}
    func liveInterrupted() { print("  (interrupted)") }
    func liveWorkspaceUpdated() { print("  (workspace updated)") }

    func liveTurnComplete(user: String, assistant: String) {
        print("RIN: \(assistant)")
        next()
    }

    func liveToolActivity(name: String, args: [String: Any]) {
        print("  tool: \(name) \(Self.json(args))")
    }

    func liveDeviceAction(id: String, name: String, args: [String: Any]) {
        DeviceActions.shared.run(name, args) { result in
            print("  ↳ \(name) → \(Self.json(result))")
            self.session.sendResult(id: id, result: result)
        }
    }

    func liveClosed(reason: String) {
        print("✗ closed: \(reason)")
        exit(prompts.isEmpty ? 0 : 1)
    }

    static func json(_ obj: Any) -> String {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else { return "\(obj)" }
        let s = String(decoding: data, as: UTF8.self)
        return s.count > 600 ? String(s.prefix(600)) + "…" : s
    }
}
