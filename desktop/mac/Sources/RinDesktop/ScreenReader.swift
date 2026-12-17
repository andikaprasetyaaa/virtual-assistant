import AppKit
import ApplicationServices
import Foundation

/// Reads the front app through the Accessibility API: what a screen reader would hear, as a
/// numbered list Rin can click by number. No screenshots, so no Screen Recording permission.
final class ScreenReader {
    static let shared = ScreenReader()

    struct Item {
        let element: AXUIElement
        let role: String
        let label: String
    }

    private(set) var lastItems: [Item] = []

    static var trusted: Bool { AXIsProcessTrusted() }

    /// Shows the system prompt that sends Andika to System Settings → Accessibility.
    static func requestTrust() {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }

    static let notTrusted: [String: Any] = [
        "error": "Rin belum punya izin Accessibility di Mac ini. Minta Andika mengizinkan Rin di System Settings → Privacy & Security → Accessibility.",
    ]

    private static let roleNames: [String: String] = [
        "AXButton": "button", "AXLink": "link", "AXTextField": "field", "AXTextArea": "field",
        "AXSearchField": "field", "AXComboBox": "field", "AXMenuItem": "menu", "AXMenuBarItem": "menu",
        "AXCheckBox": "checkbox", "AXRadioButton": "option", "AXPopUpButton": "popup", "AXTab": "tab",
        "AXCell": "row", "AXRow": "row", "AXStaticText": "text", "AXImage": "image", "AXMenuButton": "button",
        "AXDisclosureTriangle": "button", "AXSlider": "slider", "AXSwitch": "switch",
    ]

    private static func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
        var value: AnyObject?
        return AXUIElementCopyAttributeValue(el, name as CFString, &value) == .success ? value : nil
    }

    private static func string(_ el: AXUIElement, _ name: String) -> String {
        (attr(el, name) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private static func label(of el: AXUIElement) -> String {
        for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, "AXPlaceholderValue", kAXHelpAttribute] {
            let s = string(el, name as String)
            if !s.isEmpty { return s.count > 90 ? String(s.prefix(90)) + "…" : s }
        }
        return ""
    }

    private static func frame(of el: AXUIElement) -> CGRect? {
        guard let posValue = attr(el, kAXPositionAttribute as String), let sizeValue = attr(el, kAXSizeAttribute as String)
        else { return nil }
        var pos = CGPoint.zero
        var size = CGSize.zero
        AXValueGetValue(posValue as! AXValue, .cgPoint, &pos)
        AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
        return CGRect(origin: pos, size: size)
    }

    private func frontApp() -> (NSRunningApplication, AXUIElement)? {
        guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        // Chromium/Electron apps only build their accessibility tree when asked to.
        AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        return (app, ax)
    }

    private func walk(_ root: AXUIElement, limit: Int = 70) -> [Item] {
        var items: [Item] = []
        var texts = 0
        var queue: [(AXUIElement, Int)] = [(root, 0)]
        var visited = 0
        let screens = NSScreen.screens.map(\.frame).reduce(CGRect.null) { $0.union($1) }
        while !queue.isEmpty, items.count < limit, visited < 3_000 {
            let (el, depth) = queue.removeFirst()
            visited += 1
            let role = Self.string(el, kAXRoleAttribute as String)
            if let name = Self.roleNames[role] {
                let text = Self.label(of: el)
                let isField = name == "field"
                if !text.isEmpty || isField {
                    let onScreen = Self.frame(of: el).map { $0.width > 1 && $0.height > 1 && screens.intersects($0) } ?? true
                    if onScreen, !(name == "text" && (texts >= 25 || text.count < 2)) {
                        if name == "text" { texts += 1 }
                        items.append(Item(element: el, role: name, label: text.isEmpty ? "(kosong)" : text))
                    }
                }
            }
            if depth < 30, let children = Self.attr(el, kAXChildrenAttribute as String) as? [AXUIElement] {
                queue.append(contentsOf: children.map { ($0, depth + 1) })
            }
        }
        return items
    }

    func read() -> [String: Any] {
        guard Self.trusted else { return Self.notTrusted }
        guard let (app, ax) = frontApp() else { return ["error": "Tidak ada aplikasi di depan"] }
        var window: AXUIElement? = (Self.attr(ax, kAXFocusedWindowAttribute as String) as! AXUIElement?)
        if window == nil, let windows = Self.attr(ax, kAXWindowsAttribute as String) as? [AXUIElement] {
            window = windows.first
        }
        let root = window ?? ax
        lastItems = walk(root)
        var focused = ""
        if let f = Self.attr(ax, kAXFocusedUIElementAttribute as String) {
            let el = f as! AXUIElement
            focused = "\(Self.roleNames[Self.string(el, kAXRoleAttribute as String)] ?? "element"): \(Self.label(of: el))"
        }
        return [
            "app": app.localizedName ?? "",
            "window": window.map { Self.string($0, kAXTitleAttribute as String) } ?? "",
            "focused": focused,
            "items": lastItems.enumerated().map { "\($0.offset + 1). \($0.element.role): \($0.element.label)" },
        ]
    }

    /// Clicks item `index` (1-based, from the last read) or the best match for `text`.
    func click(index: Int?, text: String?) -> [String: Any] {
        guard Self.trusted else { return Self.notTrusted }
        var target: Item?
        if let index, index >= 1, index <= lastItems.count {
            target = lastItems[index - 1]
        } else if let text, !text.isEmpty, let (_, ax) = frontApp() {
            let window = (Self.attr(ax, kAXFocusedWindowAttribute as String) as! AXUIElement?) ?? ax
            let q = text.lowercased()
            let items = walk(window, limit: 400)
            target = items.first { $0.label.lowercased() == q }
                ?? items.first { $0.label.lowercased().hasPrefix(q) && $0.role != "text" }
                ?? items.first { $0.label.lowercased().contains(q) && $0.role != "text" }
                ?? items.first { $0.label.lowercased().contains(q) }
        }
        guard let target else {
            return ["clicked": false, "error": "Tidak ketemu di layar. Panggil read_screen dulu lalu klik pakai nomornya."]
        }
        if AXUIElementPerformAction(target.element, kAXPressAction as CFString) == .success {
            return ["clicked": true, "target": target.label]
        }
        // Not pressable (rows, some web content): click its middle with the mouse.
        if let f = Self.frame(of: target.element) {
            Keys.click(at: CGPoint(x: f.midX, y: f.midY))
            return ["clicked": true, "target": target.label, "via": "mouse"]
        }
        return ["clicked": false, "error": "Elemen itu tidak bisa diklik"]
    }
}
