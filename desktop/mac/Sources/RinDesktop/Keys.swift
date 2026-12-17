import AppKit
import Carbon.HIToolbox
import Foundation

/// Synthesized keyboard input. Posting events needs the Accessibility permission.
enum Keys {
    struct Combo {
        let code: CGKeyCode
        let flags: CGEventFlags
        let label: String
        var isReturn: Bool { code == CGKeyCode(kVK_Return) || code == CGKeyCode(kVK_ANSI_KeypadEnter) }
    }

    private static let named: [String: Int] = [
        "enter": kVK_Return, "return": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "spasi": kVK_Space,
        "esc": kVK_Escape, "escape": kVK_Escape, "delete": kVK_Delete, "backspace": kVK_Delete,
        "forwarddelete": kVK_ForwardDelete, "del": kVK_ForwardDelete,
        "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
        "atas": kVK_UpArrow, "bawah": kVK_DownArrow, "kiri": kVK_LeftArrow, "kanan": kVK_RightArrow,
        "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6,
        "f7": kVK_F7, "f8": kVK_F8, "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
        "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period,
        "/": kVK_ANSI_Slash, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, "[": kVK_ANSI_LeftBracket,
        "]": kVK_ANSI_RightBracket, "`": kVK_ANSI_Grave, "\\": kVK_ANSI_Backslash,
    ]

    private static let letters: [Character: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
        "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
        "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
        "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
        "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3,
        "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
    ]

    /// "cmd+shift+t" → one combo; "down down enter" → three. Nil when something is not a key.
    static func parse(_ spec: String) -> [Combo]? {
        let s = spec.lowercased().trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return nil }
        let parts = s.contains("+") ? [s.replacingOccurrences(of: " ", with: "")] : s.split(separator: " ").map(String.init)
        var combos: [Combo] = []
        for part in parts {
            var flags: CGEventFlags = []
            var key: Int?
            for token in part.split(separator: "+").map(String.init) {
                switch token {
                case "cmd", "command", "⌘": flags.insert(.maskCommand)
                case "shift", "⇧": flags.insert(.maskShift)
                case "opt", "option", "alt", "⌥": flags.insert(.maskAlternate)
                case "ctrl", "control", "⌃": flags.insert(.maskControl)
                case "fn": flags.insert(.maskSecondaryFn)
                default:
                    if let code = named[token] { key = code }
                    else if token.count == 1, let c = token.first, let code = letters[c] { key = code }
                    else { return nil }
                }
            }
            guard let key else { return nil }
            combos.append(Combo(code: CGKeyCode(key), flags: flags, label: part))
        }
        return combos
    }

    static func press(_ combo: Combo) {
        let source = CGEventSource(stateID: .hidSystemState)
        let down = CGEvent(keyboardEventSource: source, virtualKey: combo.code, keyDown: true)
        let up = CGEvent(keyboardEventSource: source, virtualKey: combo.code, keyDown: false)
        down?.flags = combo.flags
        up?.flags = combo.flags
        down?.post(tap: .cghidEventTap)
        usleep(12_000)
        up?.post(tap: .cghidEventTap)
        usleep(30_000)
    }

    static func press(_ spec: String) {
        for combo in parse(spec) ?? [] { press(combo) }
    }

    /// Types any text (emoji, Indonesian, long paragraphs) by pasting it, then puts back what
    /// was on the clipboard.
    static func paste(_ text: String) {
        let pasteboard = NSPasteboard.general
        let saved = pasteboard.string(forType: .string)
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        usleep(60_000)
        press("cmd+v")
        usleep(350_000)
        pasteboard.clearContents()
        if let saved { pasteboard.setString(saved, forType: .string) }
    }

    /// Play/pause, next, previous through the media keys (NX_KEYTYPE_*).
    static func mediaKey(_ key: Int32) {
        for down in [true, false] {
            let flags = NSEvent.ModifierFlags(rawValue: down ? 0xA00 : 0xB00)
            let data1 = Int((key << 16) | ((down ? 0xA : 0xB) << 8))
            let event = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: flags,
                                           timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                                           data1: data1, data2: -1)
            event?.cgEvent?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
    }

    static func click(at point: CGPoint) {
        let source = CGEventSource(stateID: .hidSystemState)
        for type in [CGEventType.leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?
                .post(tap: .cghidEventTap)
            usleep(40_000)
        }
    }
}
