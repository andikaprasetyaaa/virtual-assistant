import AppKit
import SwiftUI

enum RinState {
    case listening, thinking, speaking, acting, error
}

final class OverlayModel: ObservableObject {
    @Published var state: RinState = .listening
    @Published var status = "Mendengarkan…"
    @Published var userText = ""
    @Published var rinText = ""
    @Published var level: CGFloat = 0
}

/// The glowing orb: blurred gradient blobs that drift, spin faster while thinking and swell
/// with Rin's voice (or Andika's, while listening).
struct OrbView: View {
    let state: RinState
    let level: CGFloat

    private var palette: [Color] {
        switch state {
        case .listening: return [.cyan, .blue, Color(red: 0.55, green: 0.35, blue: 1), .teal]
        case .thinking: return [Color(red: 0.62, green: 0.3, blue: 1), .pink, .blue, .purple]
        case .speaking: return [.pink, Color(red: 1, green: 0.45, blue: 0.4), .purple, .orange]
        case .acting: return [.orange, .yellow, .pink, Color(red: 1, green: 0.55, blue: 0.2)]
        case .error: return [.red, .orange, .pink, .red]
        }
    }

    private var speed: Double {
        switch state {
        case .thinking: return 2.6
        case .acting: return 2.0
        case .speaking: return 1.2
        default: return 0.7
        }
    }

    var body: some View {
        TimelineView(.animation) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate * speed
            ZStack {
                // Soft halo, then four distinct colour blobs orbiting the centre.
                Circle()
                    .fill(palette[0].opacity(0.35))
                    .frame(width: 130, height: 130)
                    .scaleEffect(1 + level * 0.3)
                    .blur(radius: 28)
                ForEach(0..<4, id: \.self) { i in
                    let phase = Double(i) * .pi / 2
                    let spin = t * (i.isMultiple(of: 2) ? 1.0 : -0.8) + phase
                    Circle()
                        .fill(RadialGradient(colors: [palette[i], palette[i].opacity(0)], center: .center,
                                             startRadius: 4, endRadius: 46))
                        .frame(width: 92, height: 92)
                        .scaleEffect(1 + level * 0.5 + 0.08 * sin(t * 1.9 + phase))
                        .offset(x: (20 + level * 10) * cos(spin), y: (17 + level * 8) * sin(spin * 1.15))
                        .blur(radius: 9)
                        .blendMode(.screen)
                }
                Circle()
                    .fill(RadialGradient(colors: [.white.opacity(0.85), .white.opacity(0.0)],
                                         center: .center, startRadius: 1, endRadius: 22 + level * 18))
                    .frame(width: 80, height: 80)
                    .blendMode(.plusLighter)
                if state == .acting {
                    Circle()
                        .trim(from: 0, to: 0.3)
                        .stroke(LinearGradient(colors: [.white, .orange.opacity(0)], startPoint: .leading, endPoint: .trailing),
                                style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .frame(width: 118, height: 118)
                        .rotationEffect(.degrees(t * 160))
                }
            }
            .frame(width: 150, height: 150)
        }
    }
}

struct OverlayView: View {
    @ObservedObject var model: OverlayModel

    var body: some View {
        VStack(spacing: 4) {
            Spacer(minLength: 0)
            OrbView(state: model.state, level: model.level)
                .animation(.easeOut(duration: 0.15), value: model.level)
            VStack(spacing: 6) {
                Text(model.status)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.7))
                    .textCase(.uppercase)
                    .tracking(0.8)
                if !model.userText.isEmpty {
                    Text(model.userText)
                        .font(.system(size: 13))
                        .foregroundStyle(.white.opacity(0.6))
                        .lineLimit(2)
                        .multilineTextAlignment(.center)
                }
                if !model.rinText.isEmpty {
                    Text(model.rinText)
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(.white)
                        .lineLimit(4)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            .frame(maxWidth: 480)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .environment(\.colorScheme, .dark)
            .animation(.easeInOut(duration: 0.2), value: model.rinText)
        }
        .padding(.bottom, 8)
        .frame(width: 540, height: 340)
    }
}

/// A click-through floating panel at the bottom of the screen, on every Space and over full-screen apps.
final class OverlayWindow {
    let model = OverlayModel()
    private let panel: NSPanel

    init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 540, height: 340),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .statusBar
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = NSHostingView(rootView: OverlayView(model: model))
    }

    var visible: Bool { panel.isVisible }

    func show() {
        if let screen = NSScreen.main {
            let f = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(x: f.midX - 270, y: f.minY + 24))
        }
        guard !panel.isVisible else { return }
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.25
            panel.animator().alphaValue = 1
        }
    }

    func hide(after delay: TimeInterval = 0) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.panel.isVisible else { return }
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.35
                self.panel.animator().alphaValue = 0
            }, completionHandler: {
                self.panel.orderOut(nil)
                self.model.userText = ""
                self.model.rinText = ""
            })
        }
    }
}
