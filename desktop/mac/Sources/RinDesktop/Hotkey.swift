import Carbon
import Foundation

/// A global shortcut (default ⌃⌥R) through Carbon's hot keys: works in every app and needs no
/// Input Monitoring permission.
final class Hotkey {
    private static var action: (() -> Void)?
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?

    func register(keyCode: UInt32 = UInt32(kVK_ANSI_R), modifiers: UInt32 = UInt32(controlKey | optionKey),
                  action: @escaping () -> Void) {
        Hotkey.action = action
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            DispatchQueue.main.async { Hotkey.action?() }
            return noErr
        }, 1, &spec, nil, &handler)
        let id = EventHotKeyID(signature: OSType(0x5249_4E31), id: 1) // "RIN1"
        RegisterEventHotKey(keyCode, modifiers, id, GetApplicationEventTarget(), 0, &ref)
    }
}
