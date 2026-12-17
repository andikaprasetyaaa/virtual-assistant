import Foundation

/// Events from a live call, delivered on the main thread.
protocol LiveSessionDelegate: AnyObject {
    func liveReady(owner: Bool, device: String?)
    func liveUserText(_ text: String)
    func liveAssistantText(_ text: String)
    func liveTurnComplete(user: String, assistant: String)
    func liveAudio(_ pcm: Data, sampleRate: Double)
    func liveInterrupted()
    func liveToolActivity(name: String, args: [String: Any])
    func liveDeviceAction(id: String, name: String, args: [String: Any])
    func liveWorkspaceUpdated()
    func liveClosed(reason: String)
}

/// One voice call with Rin over the Worker's /ws/live socket (Gemini Live behind it), as the web
/// app's calls do, plus `device_action` / `device_result` for Rin's hands on this Mac.
final class LiveSession: NSObject, URLSessionWebSocketDelegate {
    weak var delegate: LiveSessionDelegate?
    private(set) var ready = false

    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private var pingTimer: Timer?
    private var finished = false

    func connect() {
        guard let url = Config.liveURL() else {
            finish("Alamat server Rin tidak valid")
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 25
        if let key = Config.ownerKey { request.setValue(key, forHTTPHeaderField: "X-Rin-Key") }
        let session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
        self.session = session
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = 16 << 20
        self.task = task
        task.resume()
        receive()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            self?.send(["type": "ping"])
        }
    }

    func close() {
        guard !finished else { return }
        finished = true
        ready = false
        pingTimer?.invalidate()
        task?.cancel(with: .normalClosure, reason: nil)
        session?.finishTasksAndInvalidate()
    }

    func sendAudio(_ pcm: Data) {
        guard ready, !pcm.isEmpty else { return }
        send(["type": "audio_chunk", "pcm_base64": pcm.base64EncodedString(), "sample_rate": 16_000])
    }

    func sendText(_ text: String) {
        send(["type": "text_turn", "text": text])
    }

    func sendResult(id: String, result: [String: Any]) {
        send(["type": "device_result", "id": id, "result": result])
    }

    private func send(_ payload: [String: Any]) {
        guard !finished, let task,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { error in
            if let error { NSLog("Rin: send failed: \(error.localizedDescription)") }
        }
    }

    private func receive() {
        task?.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                switch message {
                case .string(let text): self.handle(text)
                case .data(let data): self.handle(String(decoding: data, as: UTF8.self))
                @unknown default: break
                }
                self.receive()
            case .failure(let error):
                DispatchQueue.main.async { self.finish(Self.describe(error)) }
            }
        }
    }

    private func handle(_ text: String) {
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              let type = obj["type"] as? String else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.finished, let d = self.delegate else { return }
            switch type {
            case "live_ready":
                self.ready = true
                d.liveReady(owner: obj["owner"] as? Bool ?? false, device: obj["device"] as? String)
            case "audio_chunk":
                if let b64 = obj["pcm_base64"] as? String, let pcm = Data(base64Encoded: b64) {
                    d.liveAudio(pcm, sampleRate: (obj["sample_rate"] as? Double) ?? 24_000)
                }
            case "user_transcript_delta":
                d.liveUserText(obj["text"] as? String ?? "")
            case "assistant_transcript_delta":
                d.liveAssistantText(obj["text"] as? String ?? "")
            case "turn_complete":
                d.liveTurnComplete(user: obj["user_text"] as? String ?? "", assistant: obj["assistant_text"] as? String ?? "")
            case "interrupted":
                d.liveInterrupted()
            case "tool_activity":
                d.liveToolActivity(name: obj["name"] as? String ?? "", args: obj["args"] as? [String: Any] ?? [:])
            case "device_action":
                if let id = obj["id"] as? String, let name = obj["name"] as? String {
                    d.liveDeviceAction(id: id, name: name, args: obj["args"] as? [String: Any] ?? [:])
                }
            case "workspace_updated":
                d.liveWorkspaceUpdated()
            case "live_closed":
                self.finish("Panggilan selesai")
            case "error":
                self.finish(obj["message"] as? String ?? "Koneksi ke Rin terputus")
            default:
                break
            }
        }
    }

    private func finish(_ reason: String) {
        guard !finished else { return }
        close()
        delegate?.liveClosed(reason: reason)
    }

    private static func describe(_ error: Error) -> String {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain, ns.code == NSURLErrorBadServerResponse {
            return "Server menolak panggilan (cek kunci akses / GOOGLE_API_KEY)"
        }
        return "Koneksi ke Rin terputus: \(error.localizedDescription)"
    }

    // MARK: URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        DispatchQueue.main.async { self.finish("Panggilan selesai") }
    }
}
