// swift-tools-version:5.9
// Rin Desktop: "Hai Rin" on the Mac. Build the app bundle with scripts/build-app.sh.
import PackageDescription

let package = Package(
    name: "RinDesktop",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "RinDesktop",
            path: "Sources/RinDesktop",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("Speech"),
                .linkedFramework("Carbon"),
                .linkedFramework("ApplicationServices"),
            ]
        ),
    ]
)
