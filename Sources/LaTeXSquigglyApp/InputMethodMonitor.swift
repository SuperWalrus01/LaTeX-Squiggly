import AppKit
import Carbon.HIToolbox

/// Knows whether the keyboard is typing through an input method, such as
/// Pinyin or Hiragana, rather than a plain keyboard layout.
///
/// An input method composes: the keys pressed are not yet the text in the
/// document, and space picks a candidate instead of typing a space. The event
/// tap sees those keys before the input method does, so it would count `\alpha`
/// as typed, and on space send backspaces into a composition that holds
/// something else. With an input method selected the app stays out of the way.
///
/// The cost is a missed conversion in an input method's own Latin mode, such
/// as Romaji, which types plain letters. Switching to a keyboard layout, ABC or
/// any other, converts as usual.
///
/// Main thread only, like the event tap that reads it.
final class InputMethodMonitor: NSObject {

    /// True while the selected input source is an input method.
    private(set) var isActive = false

    /// The input source's name as macOS shows it, for the menu.
    private(set) var name: String?

    /// Fires when `isActive` or `name` changes.
    var onChange: (() -> Void)?

    private var isObserving = false

    func start() {
        guard !isObserving else { return }
        isObserving = true
        // Delivered immediately, and through the selector form because only it
        // can ask for that: AppKit holds distributed notifications back while
        // an app is not frontmost, which a menu bar app never is.
        DistributedNotificationCenter.default().addObserver(
            self, selector: #selector(sourceChanged),
            name: NSNotification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String),
            object: nil, suspensionBehavior: .deliverImmediately)
        refresh()
    }

    func stop() {
        guard isObserving else { return }
        isObserving = false
        DistributedNotificationCenter.default().removeObserver(self)
    }

    @objc private func sourceChanged() {
        refresh()
    }

    /// Asks macOS again and returns the answer. The tap calls this once,
    /// immediately before it replaces anything, so a notification that has not
    /// arrived yet cannot cost the user their text.
    @discardableResult
    func refresh() -> Bool {
        guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else {
            return update(active: false, name: nil)
        }
        let type = Self.string(source, kTISPropertyInputSourceType)
        // A keyboard layout types what its keys say. Everything else, an input
        // mode or an input method without modes, composes.
        let active = type != nil && type != (kTISTypeKeyboardLayout as String)
        return update(active: active, name: Self.string(source, kTISPropertyLocalizedName))
    }

    private func update(active: Bool, name: String?) -> Bool {
        guard active != isActive || name != self.name else { return active }
        isActive = active
        self.name = name
        onChange?()
        return active
    }

    private static func string(_ source: TISInputSource, _ key: CFString) -> String? {
        guard let raw = TISGetInputSourceProperty(source, key) else { return nil }
        return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
    }
}
