import Foundation
import Security

/// Where Rin lives and how this Mac proves it is Andika's. The owner key sits in the Keychain;
/// RIN_SERVER / RIN_KEY environment variables override both (handy for local testing).
enum Config {
    static let defaultServer = "https://rin-virtual-assistant.roronoaandikaprasetya.workers.dev"
    /// One session for the Mac, so every call continues the last one and nightly reflection learns from it.
    static let sessionId = "mac-desktop"

    private static let env = ProcessInfo.processInfo.environment
    private static let defaults = UserDefaults.standard

    static var server: String {
        get { env["RIN_SERVER"] ?? defaults.string(forKey: "server") ?? defaultServer }
        set { defaults.set(newValue, forKey: "server") }
    }

    static var voice: String {
        get { defaults.string(forKey: "voice") ?? "Leda" }
        set { defaults.set(newValue, forKey: "voice") }
    }

    static var wakeWordEnabled: Bool {
        get { defaults.object(forKey: "wakeWord") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "wakeWord") }
    }

    static var ownerKey: String? {
        if let key = env["RIN_KEY"], !key.isEmpty { return key }
        return Keychain.read()
    }

    /// wss://host/ws/live/<session>?voice=…&device=mac
    static func liveURL() -> URL? {
        guard var comps = URLComponents(string: server) else { return nil }
        comps.scheme = comps.scheme == "http" ? "ws" : "wss"
        comps.path = "/ws/live/\(sessionId)"
        comps.queryItems = [URLQueryItem(name: "voice", value: voice), URLQueryItem(name: "device", value: "mac")]
        return comps.url
    }
}

enum Keychain {
    private static let service = "id.rin.desktop"
    private static let account = "owner-key"

    private static var baseQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func read() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty
        else { return nil }
        return key
    }

    @discardableResult
    static func save(_ key: String) -> Bool {
        SecItemDelete(baseQuery as CFDictionary)
        guard !key.isEmpty else { return true }
        var query = baseQuery
        query[kSecValueData as String] = Data(key.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }
}
