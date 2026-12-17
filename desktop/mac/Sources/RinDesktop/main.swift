import AppKit
import SwiftUI

// RinDesktop                       → the menu-bar app ("Hai Rin")
// RinDesktop --text "…" [--text …] → a text-only call from the terminal (testing)
// RinDesktop --action NAME 'JSON'  → run one Mac action and print its result (testing)

let arguments = CommandLine.arguments

func values(of flag: String) -> [String] {
    arguments.indices.compactMap { i in
        arguments[i] == flag && i + 1 < arguments.count ? arguments[i + 1] : nil
    }
}

if let dir = values(of: "--snapshot").first {
    // Renders the overlay in each state to PNGs (design check without showing a window).
    let states: [(String, RinState, String, String, String)] = [
        ("listening", .listening, "Mendengarkan…", "Hai Rin, buka WhatsApp", ""),
        ("thinking", .thinking, "Sebentar…", "Hai Rin, buka WhatsApp", ""),
        ("acting", .acting, "Membuka WhatsApp…", "Hai Rin, buka WhatsApp", ""),
        ("speaking", .speaking, "Rin", "Hai Rin, buka WhatsApp", "Oke, WhatsApp-nya sudah kebuka. Mau kirim pesan ke siapa?"),
    ]
    MainActor.assumeIsolated {
    for (name, state, status, user, rin) in states {
        let model = OverlayModel()
        model.state = state
        model.status = status
        model.userText = user
        model.rinText = rin
        model.level = state == .speaking ? 0.5 : 0.15
        let view = OverlayView(model: model).background(Color(red: 0.12, green: 0.13, blue: 0.18))
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        if let image = renderer.nsImage, let tiff = image.tiffRepresentation,
           let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("overlay-\(name).png"))
        }
    }
    }
    print("snapshots in \(dir)")
} else if !values(of: "--text").isEmpty {
    TextMode(prompts: values(of: "--text")).run()
} else if let name = values(of: "--action").first {
    let raw = arguments.last.flatMap { $0 == name ? nil : $0 } ?? "{}"
    let args = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] ?? [:]
    DeviceActions.shared.run(name, args) { result in
        print(TextMode.json(result))
        exit(0)
    }
    RunLoop.main.run()
} else {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
