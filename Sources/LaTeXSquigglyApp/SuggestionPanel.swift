import AppKit
import InputTracking

/// The list of symbols beside the caret.
///
/// It never becomes key and never activates the app, so the keys keep going to
/// whatever the user is typing in: the event tap works the list, and this only
/// draws it and reports clicks.
@MainActor
final class SuggestionPanel {

    /// Where the user last clicked, in AppKit's screen coordinates.
    var lastClick: NSPoint?

    /// A row was clicked.
    var onPick: ((Int) -> Void)?

    private final class Panel: NSPanel {
        override var canBecomeKey: Bool { false }
        override var canBecomeMain: Bool { false }
    }

    private lazy var panel: Panel = {
        let panel = Panel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                          backing: .buffered, defer: true)
        panel.level = .popUpMenu
        panel.hidesOnDeactivate = false
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.animationBehavior = .none
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.contentView = view
        return panel
    }()
    private lazy var view: SuggestionView = {
        let view = SuggestionView()
        view.onPick = { [weak self] in self?.onPick?($0) }
        return view
    }()

    /// Each opening or closing is a new turn, so a caret found for a list that
    /// has since closed is ignored.
    private var turn = 0
    private var scrollMonitor: Any?

    func show(_ list: SuggestionList) {
        turn += 1
        let current = turn
        view.list = list
        // The app has not drawn the character yet: the tap sees it first.
        look(for: list.typed.utf16.count + 1, turn: current, waiting: [0.03, 0.3, 0.7, 1.5])
    }

    /// Looks for the caret after the first wait, and again after each of the
    /// others for as long as the answer is only a stand-in.
    private func look(for length: Int, turn current: Int, waiting: [TimeInterval]) {
        guard let wait = waiting.first else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
            guard let self, self.turn == current else { return }
            CaretLocator.locate(last: length, lastClick: self.lastClick) { place in
                MainActor.assumeIsolated {
                    guard self.turn == current else { return }
                    self.place(beside: place?.box)
                    if place?.isExact != true {
                        self.look(for: length, turn: current, waiting: Array(waiting.dropFirst()))
                    }
                }
            }
        }
    }

    /// The highlight moved: nothing to look for again.
    func update(_ list: SuggestionList) {
        view.list = list
    }

    func hide() {
        turn += 1
        if let scrollMonitor { NSEvent.removeMonitor(scrollMonitor) }
        scrollMonitor = nil
        panel.orderOut(nil)
    }

    /// Whether a point in AppKit's screen coordinates is on the open list.
    func contains(_ point: NSPoint) -> Bool {
        panel.isVisible && panel.frame.contains(point)
    }

    private func place(beside box: NSRect?) {
        let size = view.fittingSize
        let origin: NSPoint
        if let box {
            let screen = NSScreen.screens.first { $0.frame.contains(NSPoint(x: box.minX, y: box.midY)) }
            let area = (screen ?? NSScreen.main)?.visibleFrame ?? box
            let x = min(max(area.minX + 4, box.minX - SuggestionView.textInset), area.maxX - size.width - 4)
            let below = box.minY - 6 - size.height
            origin = NSPoint(x: x, y: below >= area.minY ? below : box.maxY + 6)
        } else {
            let pointer = NSEvent.mouseLocation
            let screen = NSScreen.screens.first { $0.frame.contains(pointer) } ?? NSScreen.main
            let area = screen?.visibleFrame ?? .zero
            origin = NSPoint(x: area.maxX - size.width - 16, y: area.maxY - size.height - 8)
        }
        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        panel.invalidateShadow()
        panel.orderFrontRegardless()

        // The text moves away from under the list. Global: it is another app's.
        if scrollMonitor == nil {
            scrollMonitor = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.turn += 1
                    self?.panel.orderOut(nil)
                }
            }
        }
    }
}

/// Draws the rows: the command, the everyday name that matched, the symbol.
private final class SuggestionView: NSView {

    static let textInset: CGFloat = 14
    private let rowHeight: CGFloat = 28
    private let footerHeight: CGFloat = 22
    private let inset: CGFloat = 5

    var onPick: ((Int) -> Void)?
    var list: SuggestionList? { didSet { needsDisplay = true } }

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private static func dynamic(_ light: NSColor, _ dark: NSColor) -> NSColor {
        NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
    }
    private static let background = dynamic(NSColor(srgbRed: 1, green: 0.992, blue: 0.976, alpha: 1),
                                            NSColor(srgbRed: 0.145, green: 0.13, blue: 0.118, alpha: 1))
    private static let accent = NSColor(srgbRed: 0.725, green: 0.306, blue: 0.047, alpha: 1)

    private let commandFont = NSFont.monospacedSystemFont(ofSize: 13, weight: .medium)
    private let nameFont = NSFont.systemFont(ofSize: 12)
    private let glyphFont = NSFont.systemFont(ofSize: 16)

    private func text(_ string: String, _ font: NSFont, _ color: NSColor) -> NSAttributedString {
        NSAttributedString(string: string, attributes: [.font: font, .foregroundColor: color])
    }

    override var fittingSize: NSSize {
        guard let list else { return .zero }
        let widest = list.items.map { item in
            text("\\\(item.command)", commandFont, .labelColor).size().width
                + (item.name.map { text($0, nameFont, .labelColor).size().width + 8 } ?? 0)
                + text(item.glyph, glyphFont, .labelColor).size().width
        }.max() ?? 0
        return NSSize(width: min(420, max(230, widest.rounded(.up) + Self.textInset * 2 + 24)),
                      height: inset * 2 + rowHeight * CGFloat(list.items.count) + footerHeight)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let list else { return }
        let outline = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 10, yRadius: 10)
        Self.background.setFill()
        outline.fill()
        NSColor.separatorColor.setStroke()
        outline.stroke()

        for (index, item) in list.items.enumerated() {
            let row = NSRect(x: inset, y: inset + rowHeight * CGFloat(index),
                             width: bounds.width - inset * 2, height: rowHeight)
            let chosen = index == list.index
            if chosen {
                Self.accent.setFill()
                NSBezierPath(roundedRect: row, xRadius: 6, yRadius: 6).fill()
            }
            let main: NSColor = chosen ? .white : .labelColor
            let command = text("\\\(item.command)", commandFont, main)
            let glyph = text(item.glyph, glyphFont, main)
            func centred(_ string: NSAttributedString, x: CGFloat) {
                string.draw(at: NSPoint(x: x, y: row.midY - string.size().height / 2))
            }
            centred(command, x: Self.textInset)
            if let name = item.name {
                centred(text(name, nameFont, chosen ? .white : .secondaryLabelColor),
                        x: Self.textInset + command.size().width + 8)
            }
            centred(glyph, x: bounds.width - Self.textInset - glyph.size().width)
        }
        text("Space, Tab or Return inserts", .systemFont(ofSize: 11), .secondaryLabelColor)
            .draw(at: NSPoint(x: Self.textInset, y: bounds.height - inset - footerHeight + 4))
    }

    override func mouseDown(with event: NSEvent) {
        let y = convert(event.locationInWindow, from: nil).y - inset
        let row = Int(y / rowHeight)
        if y >= 0, row < list?.items.count ?? 0 { onPick?(row) }
    }
}
