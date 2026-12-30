import AppKit
import ApplicationServices

/// Finds where on the screen the user is typing, through the Accessibility API,
/// so the list of suggestions can appear there.
///
/// Privacy: only positions are asked for, never text. It uses the Accessibility
/// permission the app already needs in order to type.
///
/// Apps answer this differently, so three questions are asked in turn: where
/// the characters just typed are (most native apps), where the selection is
/// (web views, which count in text markers rather than numbers), and where the
/// field itself is.
///
/// Electron apps, such as Claude, Slack and VS Code, answer none of them until
/// something asks for accessibility with `AXManualAccessibility`. It is set the
/// first time a command is typed in one, and the answer comes a moment later.
/// Until then, and in an app that never answers, the last click inside the
/// window stands in: it is usually what put the caret in the text box.
enum CaretLocator {

    struct Place {
        let box: NSRect
        /// False for a stand-in, which is worth asking about again.
        let isExact: Bool
    }

    /// Only touched on `queue`.
    private static var switchedOn: Set<pid_t> = []

    /// Off the main thread: the event tap runs there, and an app slow to answer
    /// would hold up the user's keys.
    private static let queue = DispatchQueue(label: "caret-locator", qos: .userInteractive)

    /// Per request, and there are about six.
    private static let messagingTimeout: Float = 0.1

    /// Calls back on the main thread with the box of the last `length` UTF-16
    /// units before the caret, in AppKit's screen coordinates, or nil.
    static func locate(last length: Int, lastClick: NSPoint?, completion: @escaping (Place?) -> Void) {
        guard let app = NSWorkspace.shared.frontmostApplication?.processIdentifier,
              let primaryHeight = NSScreen.screens.first?.frame.height else {
            completion(nil)
            return
        }
        let screens = NSScreen.screens.map(\.frame)
        queue.async {
            // Accessibility counts down from the top of the primary screen.
            func flipped(_ box: CGRect) -> NSRect {
                NSRect(x: box.minX, y: primaryHeight - box.maxY, width: box.width, height: box.height)
            }
            func visible(_ box: NSRect) -> Bool {
                screens.contains { $0.insetBy(dx: -1, dy: -1).contains(NSPoint(x: box.minX, y: box.midY)) }
            }
            var place: Place?
            if let box = find(in: app, last: length).map(flipped), visible(box) {
                place = Place(box: box, isExact: true)
            } else {
                switchOnAccessibility(of: app)
                if let window = windowFrame(of: app).map(flipped) {
                    let point = lastClick.flatMap { window.contains($0) ? $0 : nil }
                        ?? NSPoint(x: window.midX - 115, y: window.minY + 40)
                    let box = NSRect(x: point.x, y: point.y - 10, width: 1, height: 20)
                    if visible(box) { place = Place(box: box, isExact: false) }
                }
            }
            DispatchQueue.main.async { completion(place) }
        }
    }

    /// Asked once of each app, and only of one that says it is switched off:
    /// keeping it on costs that app a little work.
    private static func switchOnAccessibility(of pid: pid_t) {
        guard switchedOn.insert(pid).inserted else { return }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        guard copy(app, "AXManualAccessibility") as? Bool == false else { return }
        AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }

    private static func windowFrame(of pid: pid_t) -> CGRect? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        guard let window = copy(app, kAXFocusedWindowAttribute),
              CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
        return frame(of: window as! AXUIElement)
    }

    private static func find(in pid: pid_t, last length: Int) -> CGRect? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        guard let focused = copy(app, kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let element = focused as! AXUIElement
        AXUIElementSetMessagingTimeout(element, messagingTimeout)
        return typedBox(element, length) ?? selectionBox(element) ?? fieldBox(element)
    }

    private static func typedBox(_ element: AXUIElement, _ length: Int) -> CGRect? {
        guard let value = copy(element, kAXSelectedTextRangeAttribute),
              CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var selection = CFRange()
        guard AXValueGetValue(value as! AXValue, .cfRange, &selection), selection.location > 0
        else { return nil }
        let back = min(length, selection.location)
        var typed = CFRange(location: selection.location - back, length: back)
        guard let range = AXValueCreate(.cfRange, &typed) else { return nil }
        return box(element, kAXBoundsForRangeParameterizedAttribute, range)
    }

    private static func selectionBox(_ element: AXUIElement) -> CGRect? {
        guard let range = copy(element, "AXSelectedTextMarkerRange") else { return nil }
        return box(element, "AXBoundsForTextMarkerRange", range)
    }

    /// The field, when it is a line or two: under a whole page or document it
    /// would say nothing about where the caret is.
    private static func fieldBox(_ element: AXUIElement) -> CGRect? {
        guard let frame = frame(of: element), frame.height > 4, frame.height < 80 else { return nil }
        return frame
    }

    private static func frame(of element: AXUIElement) -> CGRect? {
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard let position = copy(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let extent = copy(element, kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(extent as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: origin, size: size)
    }

    private static func box(_ element: AXUIElement, _ attribute: String, _ range: CFTypeRef) -> CGRect? {
        var value: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(element, attribute as CFString, range, &value) == .success,
              let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var box = CGRect.zero
        // Apps that do not know answer with an empty box, or one at the origin.
        guard AXValueGetValue(value as! AXValue, .cgRect, &box),
              box.height > 4, box.height < 300, box.origin != .zero else { return nil }
        return box
    }

    private static func copy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
    }
}
