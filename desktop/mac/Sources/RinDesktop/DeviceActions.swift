import AppKit
import Foundation

/// Runs the device tools Rin calls (see frontend/worker/device.ts) on this Mac.
/// Everything runs off the main thread, one action at a time.
final class DeviceActions {
    static let shared = DeviceActions()

    private let queue = DispatchQueue(label: "id.rin.desktop.actions")
    /// The chat app holding a typed, unsent draft (compose_message → press_send).
    private var draft: (bundleId: String, at: Date, to: String)?

    /// Apps whose Enter key sends a message: press_keys never presses Enter in them.
    private static let chatApps: Set<String> = [
        "net.whatsapp.WhatsApp", "desktop.WhatsApp", "ru.keepcoder.Telegram", "org.telegram.desktop",
        "com.apple.MobileSMS", "com.tinyspeck.slackmacgap", "com.hnc.Discord", "com.apple.mail",
        "com.microsoft.teams2", "jp.naver.line.mac",
    ]

    private static let knownApps: [String: [String]] = [
        "whatsapp": ["net.whatsapp.WhatsApp", "desktop.WhatsApp"], "wa": ["net.whatsapp.WhatsApp", "desktop.WhatsApp"],
        "telegram": ["ru.keepcoder.Telegram", "org.telegram.desktop"],
        "safari": ["com.apple.Safari"], "chrome": ["com.google.Chrome"], "google chrome": ["com.google.Chrome"],
        "browser": ["com.google.Chrome", "com.apple.Safari"], "arc": ["company.thebrowser.Browser"],
        "spotify": ["com.spotify.client"], "music": ["com.apple.Music"], "musik": ["com.apple.Music"],
        "notes": ["com.apple.Notes"], "catatan": ["com.apple.Notes"],
        "calendar": ["com.apple.iCal"], "kalender": ["com.apple.iCal"],
        "reminders": ["com.apple.reminders"], "pengingat": ["com.apple.reminders"],
        "mail": ["com.apple.mail"], "email": ["com.apple.mail"],
        "messages": ["com.apple.MobileSMS"], "pesan": ["com.apple.MobileSMS"], "imessage": ["com.apple.MobileSMS"],
        "finder": ["com.apple.finder"], "terminal": ["com.apple.Terminal"],
        "vscode": ["com.microsoft.VSCode"], "vs code": ["com.microsoft.VSCode"], "visual studio code": ["com.microsoft.VSCode"],
        "calculator": ["com.apple.calculator"], "kalkulator": ["com.apple.calculator"],
        "settings": ["com.apple.systempreferences"], "pengaturan": ["com.apple.systempreferences"],
        "system settings": ["com.apple.systempreferences"],
        "photos": ["com.apple.Photos"], "foto": ["com.apple.Photos"], "maps": ["com.apple.Maps"], "peta": ["com.apple.Maps"],
        "facetime": ["com.apple.FaceTime"], "zoom": ["us.zoom.xos"], "slack": ["com.tinyspeck.slackmacgap"],
        "discord": ["com.hnc.Discord"], "notion": ["notion.id"], "word": ["com.microsoft.Word"],
        "excel": ["com.microsoft.Excel"], "powerpoint": ["com.microsoft.Powerpoint"],
        "app store": ["com.apple.AppStore"], "preview": ["com.apple.Preview"],
    ]

    /// Web versions for apps that are not installed.
    private static let webFallback: [String: String] = [
        "whatsapp": "https://web.whatsapp.com", "wa": "https://web.whatsapp.com",
        "telegram": "https://web.telegram.org", "youtube": "https://www.youtube.com",
        "gmail": "https://mail.google.com", "instagram": "https://www.instagram.com",
        "spotify": "https://open.spotify.com", "chatgpt": "https://chatgpt.com",
        "google": "https://www.google.com", "maps": "https://maps.google.com",
        "github": "https://github.com", "notion": "https://www.notion.so",
    ]

    func run(_ name: String, _ args: [String: Any], done: @escaping ([String: Any]) -> Void) {
        queue.async {
            let result = self.perform(name, args)
            DispatchQueue.main.async { done(result) }
        }
    }

    /// What the overlay says while an action runs.
    static func describe(_ name: String, _ args: [String: Any]) -> String {
        let s = { (k: String) in (args[k] as? String) ?? "" }
        switch name {
        case "open_app": return "Membuka \(s("name"))…"
        case "open_url": return "Membuka tautan…"
        case "read_screen": return "Melihat layar…"
        case "click": return "Mengeklik \(s("text").isEmpty ? "#\(args["index"] ?? "")" : s("text"))…"
        case "type_text": return "Mengetik…"
        case "press_keys": return "Menekan \(s("keys"))…"
        case "compose_message": return "Menulis pesan ke \(s("to"))…"
        case "press_send": return "Mengirim pesan…"
        case "media_control": return "Mengatur musik…"
        case "run_shortcut": return "Menjalankan \(s("name"))…"
        case "create_reminder": return "Bikin pengingat…"
        case "create_ticket": return "Mencatat tugas…"
        case "get_daily_triage": return "Cek prioritas hari ini…"
        case "web_search": return "Mencari di web…"
        case "read_url": return "Membaca halaman…"
        case "search_past_chats": return "Mengingat obrolan lama…"
        case "remember_fact", "save_knowledge": return "Menyimpan ke ingatan…"
        case "complete_ticket": return "Menandai tugas selesai…"
        default: return "Sebentar…"
        }
    }

    private func perform(_ name: String, _ args: [String: Any]) -> [String: Any] {
        let s = { (k: String) in ((args[k] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        switch name {
        case "open_app": return openApp(s("name"))
        case "open_url": return openURL(s("url"))
        case "read_screen": return onMain { ScreenReader.shared.read() }
        case "click":
            let index = (args["index"] as? Int) ?? (args["index"] as? Double).map(Int.init)
            return onMain { ScreenReader.shared.click(index: index, text: s("text")) }
        case "type_text": return typeText(args["text"] as? String ?? "")
        case "press_keys": return pressKeys(s("keys"))
        case "compose_message": return compose(app: s("app").lowercased(), to: s("to"), text: args["text"] as? String ?? "")
        case "press_send": return pressSend()
        case "media_control": return media(s("action"), level: (args["level"] as? Int) ?? (args["level"] as? Double).map(Int.init))
        case "run_shortcut": return runShortcut(s("name"), input: s("input"))
        default: return ["error": "Unknown device action \(name)"]
        }
    }

    private func onMain<T>(_ work: () -> T) -> T {
        Thread.isMainThread ? work() : DispatchQueue.main.sync(execute: work)
    }

    // MARK: Apps and links

    private func appURL(_ name: String) -> URL? {
        let q = name.lowercased().replacingOccurrences(of: ".app", with: "")
        for id in Self.knownApps[q] ?? [] {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return url }
        }
        let fm = FileManager.default
        let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                    "/Applications/Utilities", NSHomeDirectory() + "/Applications"]
        var partial: URL?
        for dir in dirs {
            guard let entries = try? fm.contentsOfDirectory(atPath: dir) else { continue }
            for entry in entries where entry.hasSuffix(".app") {
                let base = entry.dropLast(4).lowercased()
                if base == q { return URL(fileURLWithPath: dir).appendingPathComponent(entry) }
                if partial == nil, base.contains(q) { partial = URL(fileURLWithPath: dir).appendingPathComponent(entry) }
            }
        }
        return partial
    }

    private func openApp(_ name: String) -> [String: Any] {
        guard !name.isEmpty else { return ["opened": false, "error": "No app name"] }
        if let url = appURL(name) {
            let sem = DispatchSemaphore(value: 0)
            var failure: Error?
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            NSWorkspace.shared.openApplication(at: url, configuration: config) { _, error in
                failure = error
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + 8)
            if let failure { return ["opened": false, "error": failure.localizedDescription] }
            usleep(600_000)
            return ["opened": true, "app": url.deletingPathExtension().lastPathComponent]
        }
        if let web = Self.webFallback[name.lowercased()], let url = URL(string: web) {
            NSWorkspace.shared.open(url)
            return ["opened": true, "app": "\(name) (web, in the browser)", "note": "The \(name) app is not installed on this Mac, so its website was opened."]
        }
        return ["opened": false, "error": "\(name) is not installed on this Mac."]
    }

    private func openURL(_ raw: String) -> [String: Any] {
        var text = raw
        if !text.contains(":") { text = "https://" + text }
        guard let url = URL(string: text) else { return ["opened": false, "error": "Invalid URL"] }
        let ok = NSWorkspace.shared.open(url)
        usleep(500_000)
        return ok ? ["opened": true, "url": url.absoluteString] : ["opened": false, "error": "Nothing on this Mac opens that link"]
    }

    // MARK: Keyboard

    private func frontBundleId() -> String {
        onMain { NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "" }
    }

    private func typeText(_ text: String) -> [String: Any] {
        guard ScreenReader.trusted else { return ScreenReader.notTrusted }
        guard !text.isEmpty else { return ["typed": false, "error": "No text"] }
        Keys.paste(text)
        return ["typed": true, "chars": text.count]
    }

    private func pressKeys(_ spec: String) -> [String: Any] {
        guard ScreenReader.trusted else { return ScreenReader.notTrusted }
        guard let combos = Keys.parse(spec) else { return ["pressed": false, "error": "Unknown key \"\(spec)\""] }
        if Self.chatApps.contains(frontBundleId()), combos.contains(where: { $0.isReturn && !$0.flags.contains(.maskShift) }) {
            return ["pressed": false, "error": "Enter is blocked in chat apps. Use compose_message, read it back, and press_send after Andika says to send."]
        }
        for combo in combos { Keys.press(combo) }
        return ["pressed": spec]
    }

    // MARK: Messages

    private static func phoneDigits(_ to: String) -> String? {
        let digits = to.filter(\.isNumber)
        guard digits.count >= 8, to.allSatisfy({ $0.isNumber || " +-().".contains($0) }) else { return nil }
        if digits.hasPrefix("0") { return "62" + digits.dropFirst() } // Indonesian local number
        return digits
    }

    private func installed(_ ids: [String]) -> String? {
        ids.first { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil }
    }

    private func activate(_ bundleId: String) {
        onMain {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
                let config = NSWorkspace.OpenConfiguration()
                config.activates = true
                NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: nil)
            }
        }
        usleep(900_000)
    }

    /// Opens the chat and types the text; never presses Enter.
    private func compose(app: String, to: String, text: String) -> [String: Any] {
        guard ScreenReader.trusted else { return ScreenReader.notTrusted }
        guard !to.isEmpty, !text.isEmpty else { return ["composed": false, "error": "Need both a recipient and a text"] }
        let enc = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?"))) ?? text
        switch app {
        case "whatsapp", "wa":
            let appId = installed(["net.whatsapp.WhatsApp", "desktop.WhatsApp"])
            if let phone = Self.phoneDigits(to) {
                let link = appId != nil ? "whatsapp://send?phone=\(phone)&text=\(enc)" : "https://web.whatsapp.com/send?phone=\(phone)&text=\(enc)"
                guard let url = URL(string: link) else { return ["composed": false, "error": "Bad number"] }
                onMain { _ = NSWorkspace.shared.open(url) }
                usleep(appId != nil ? 2_500_000 : 6_000_000)
                let holder = appId ?? frontBundleId()
                draft = (holder, Date(), to)
                return ["composed": true, "to": to, "via": appId != nil ? "WhatsApp" : "WhatsApp Web", "note": "Draft typed in the chat, not sent."]
            }
            guard let appId else {
                return ["composed": false, "error": "WhatsApp for Mac is not installed, and WhatsApp Web cannot be searched by name reliably. Ask Andika for the phone number, or to install WhatsApp from the App Store."]
            }
            return searchAndType(appId: appId, searchKeys: "cmd+f", to: to, text: text)
        case "telegram":
            guard let appId = installed(["ru.keepcoder.Telegram", "org.telegram.desktop"]) else {
                return ["composed": false, "error": "Telegram is not installed on this Mac."]
            }
            if to.hasPrefix("@"), let url = URL(string: "tg://resolve?domain=\(to.dropFirst())") {
                onMain { _ = NSWorkspace.shared.open(url) }
                usleep(2_000_000)
                Keys.paste(text)
                draft = (appId, Date(), to)
                return ["composed": true, "to": to, "note": "Draft typed, not sent."]
            }
            return searchAndType(appId: appId, searchKeys: "cmd+f", to: to, text: text)
        case "messages", "imessage", "sms":
            let appId = "com.apple.MobileSMS"
            if let phone = Self.phoneDigits(to), let url = URL(string: "sms:+\(phone)") {
                onMain { _ = NSWorkspace.shared.open(url) }
                usleep(2_000_000)
                Keys.paste(text)
                draft = (appId, Date(), to)
                return ["composed": true, "to": to, "note": "Draft typed, not sent."]
            }
            activate(appId)
            Keys.press("cmd+n")
            usleep(500_000)
            Keys.paste(to)
            usleep(1_200_000)
            Keys.press("enter") // picks the contact in the To: field; does not send
            usleep(600_000)
            Keys.paste(text)
            draft = (appId, Date(), to)
            return ["composed": true, "to": to, "note": "Draft typed, not sent. Check with read_screen that the right person is in To:."]
        default:
            return ["composed": false, "error": "compose_message supports whatsapp, telegram and messages. For other apps use open_app, click and type_text."]
        }
    }

    /// Search the chat list, open the top result, type the draft.
    private func searchAndType(appId: String, searchKeys: String, to: String, text: String) -> [String: Any] {
        activate(appId)
        Keys.press(searchKeys)
        usleep(400_000)
        Keys.paste(to)
        usleep(1_500_000)
        Keys.press("enter") // opens the first search result
        usleep(1_000_000)
        Keys.paste(text)
        draft = (appId, Date(), to)
        return [
            "composed": true, "to": to,
            "note": "Opened the first search result for \(to) and typed the draft, not sent. Call read_screen to check the chat title matches before asking Andika.",
        ]
    }

    private func pressSend() -> [String: Any] {
        guard ScreenReader.trusted else { return ScreenReader.notTrusted }
        guard let draft, Date().timeIntervalSince(draft.at) < 300 else {
            return ["sent": false, "error": "No recent draft on this Mac. Use compose_message first."]
        }
        activate(draft.bundleId)
        Keys.press("enter")
        self.draft = nil
        return ["sent": true, "to": draft.to]
    }

    // MARK: Media and Shortcuts

    private func appleScript(_ source: String) -> String? {
        onMain {
            var error: NSDictionary?
            let out = NSAppleScript(source: source)?.executeAndReturnError(&error)
            return error == nil ? (out?.stringValue ?? "") : nil
        }
    }

    private func media(_ action: String, level: Int?) -> [String: Any] {
        switch action {
        case "play_pause": Keys.mediaKey(16)
        case "next": Keys.mediaKey(17)
        case "previous": Keys.mediaKey(18)
        case "mute": _ = appleScript("set volume output muted (not (output muted of (get volume settings)))")
        case "volume_up", "volume_down", "set_volume":
            let current = Int(appleScript("output volume of (get volume settings)") ?? "") ?? 50
            let target = action == "set_volume" ? (level ?? current) : current + (action == "volume_up" ? 12 : -12)
            let clamped = max(0, min(100, target))
            _ = appleScript("set volume output volume \(clamped)")
            return ["done": action, "volume": clamped]
        default:
            return ["done": false, "error": "Unknown media action"]
        }
        return ["done": action]
    }

    private func runShortcut(_ name: String, input: String) -> [String: Any] {
        let list = name == "?" || name.isEmpty
        var arguments = list ? ["list"] : ["run", name]
        let tmp = FileManager.default.temporaryDirectory
        let inPath = tmp.appendingPathComponent("rin-shortcut-in.txt")
        let outPath = tmp.appendingPathComponent("rin-shortcut-out.txt")
        try? FileManager.default.removeItem(at: outPath)
        if !list {
            if !input.isEmpty, (try? input.write(to: inPath, atomically: true, encoding: .utf8)) != nil {
                arguments += ["--input-path", inPath.path]
            }
            arguments += ["--output-path", outPath.path]
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/shortcuts")
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        do { try process.run() } catch { return ["ran": false, "error": error.localizedDescription] }
        let deadline = Date().addingTimeInterval(20)
        while process.isRunning, Date() < deadline { usleep(100_000) }
        if process.isRunning { process.terminate(); return ["ran": false, "error": "Shortcut took too long"] }
        let console = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        if list { return ["shortcuts": console.split(separator: "\n").prefix(80).map(String.init)] }
        let output = (try? String(contentsOf: outPath, encoding: .utf8)) ?? ""
        guard process.terminationStatus == 0 else {
            return ["ran": false, "error": String(console.prefix(300))]
        }
        return ["ran": true, "output": String(output.prefix(1_500))]
    }
}
