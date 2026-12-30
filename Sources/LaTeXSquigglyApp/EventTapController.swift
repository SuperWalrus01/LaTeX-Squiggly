import AppKit
import AppSuppression
import Carbon.HIToolbox
import InputTracking

/// Owns the CGEventTap and the rolling input buffer.
///
/// Threading: the tap source is attached to the main run loop, so `handle` runs
/// on the main thread and the buffer is only ever touched there. The
/// replacement is posted synchronously from inside the callback — see the note
/// on `handle` for why that is deliberate rather than lazy.
final class EventTapController {

    private var tap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var buffer = InputBuffer()
    /// The block-based observer API hands back a token, and that token is the
    /// only thing `removeObserver` will accept. Passing `self` instead removed
    /// nothing, so every stop/start cycle left another observer behind.
    private var activationObserver: NSObjectProtocol?

    /// Called with an explanation the user needs to see.
    var onNotice: ((String) -> Void)?
    /// Called when macOS disabled the tap under us, usually a revoked permission.
    var onTapDisabled: (() -> Void)?

    /// Decides whether conversion is allowed wherever the user is typing.
    /// Nil only in tests and in the diagnostics path, where it means "allowed".
    var suppression: SuppressionGate?

    /// Says whether an input method is composing what is typed, in which case
    /// nothing is remembered or replaced. Nil means "never".
    var inputMethod: InputMethodMonitor?

    /// Draws the list of suggestions. Nil means there is none.
    var suggestionPanel: SuggestionPanel?

    /// The open list. Only touched on the main thread, like the buffer.
    private var list: SuggestionList?
    /// Esc hides the list until the command being typed ends.
    private var dismissed = false

    private(set) var isRunning = false

    // MARK: Lifecycle

    @discardableResult
    func start() -> Bool {
        guard !isRunning else { return true }

        // Mouse-down is watched purely to forget: see `handle`. Only the down
        // events, never movement, which is a firehose and moves no caret.
        let mask = CGEventMask(1 << CGEventType.keyDown.rawValue)
            | CGEventMask(1 << CGEventType.leftMouseDown.rawValue)
            | CGEventMask(1 << CGEventType.rightMouseDown.rawValue)
            | CGEventMask(1 << CGEventType.otherMouseDown.rawValue)
        // .defaultTap rather than .listenOnly: completing a trigger has to
        // suppress the terminator keystroke, which a listen-only tap cannot do.
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: mask,
            callback: eventTapCallback,
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            // Almost always a missing permission rather than a real failure.
            return false
        }

        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)

        self.tap = tap
        self.runLoopSource = source
        self.isRunning = true
        forget()

        observeApplicationSwitches()
        return true
    }

    func stop() {
        guard isRunning else { return }
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: false)
            CFMachPortInvalidate(tap)
        }
        if let runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), runLoopSource, .commonModes)
        }
        tap = nil
        runLoopSource = nil
        isRunning = false
        forget()
        if let activationObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(activationObserver)
        }
        activationObserver = nil
    }

    /// Switching apps moves the cursor somewhere we know nothing about.
    /// The buffer describes text in front of a cursor that has since moved, or
    /// text in a place we are no longer allowed to touch.
    func resetBuffer() {
        forget()
    }

    private func forget() {
        buffer.reset()
        refreshList()
    }

    // MARK: Suggestions

    /// Brings the list in line with the buffer. Drawing is dispatched, because
    /// UI work must not run inside the callback.
    private func refreshList() {
        let wasOpen = list != nil
        let open = Preferences.suggestions ? SuggestionList(buffer: buffer.text) : nil
        if CommandCompletion.partialCommand(in: buffer.text) == nil { dismissed = false }
        list = dismissed ? nil : open
        guard wasOpen || list != nil else { return }
        draw { [list] panel in
            if let list { panel.show(list) } else { panel.hide() }
        }
    }

    private func draw(_ work: @escaping @MainActor (SuggestionPanel) -> Void) {
        guard let suggestionPanel else { return }
        DispatchQueue.main.async { MainActor.assumeIsolated { work(suggestionPanel) } }
    }

    /// Whether the list used the key.
    private func listTakes(_ event: CGEvent) -> Bool {
        guard list != nil, !event.flags.contains(.maskAlternate) else { return false }
        let key: SuggestionList.Key
        switch Int(event.getIntegerValueField(.keyboardEventKeycode)) {
        case kVK_UpArrow: key = .up
        case kVK_DownArrow: key = .down
        case kVK_Tab: key = .tab
        case kVK_Return, kVK_ANSI_KeypadEnter: key = .enter
        case kVK_Escape: key = .escape
        // By what it types, as the terminator is below: dictation and key
        // remappers send a space without the space bar's key code.
        default:
            guard event.typedString() == " " else { return false }
            key = .space
        }
        switch list!.decide(key, shift: event.flags.contains(.maskShift)) {
        case .moved:
            draw { [list] panel in if let list { panel.update(list) } }
            return true
        case .hide:
            dismissed = true
            refreshList()
            return true
        case .insert(let space):
            return accept(terminator: space ? " " : "")
        case .pass:
            return false
        }
    }

    /// A row was clicked.
    func pick(_ row: Int) {
        guard list != nil else { return }
        list?.select(row)
        _ = accept(terminator: "")
    }

    /// Types the highlighted symbol in place of what was typed. False, and
    /// nothing changed, when this turns out to be somewhere to stay out of.
    private func accept(terminator: String) -> Bool {
        // Asking again can find that the page has changed, which forgets the
        // buffer and closes the list: then the caret is no longer known.
        guard let list, suppression?.verified().reason == nil, inputMethod?.refresh() != true,
              self.list == list else {
            forget()
            return false
        }
        let item = list.selected
        let replacement = CommandCompletion.replacement(accepting: item, typed: list.typed,
                                                        buffer: buffer.text, terminator: terminator,
                                                        options: Preferences.conversionOptions)
        TextReplacer.perform(replacement)
        if terminator.isEmpty || item.isStructure {
            // Perhaps the middle of a longer command, such as `\frac{`.
            for _ in 0..<replacement.deleteCount { buffer.deleteBackward() }
            buffer.insert(replacement.insert)
            refreshList()
        } else {
            forget()
        }
        if let notice = replacement.notice {
            DispatchQueue.main.async { [weak self] in self?.onNotice?(notice) }
        }
        return true
    }

    private func observeApplicationSwitches() {
        guard activationObserver == nil else { return }
        activationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            self?.forget()
        }
    }

    // MARK: The callback

    /// - Note: The replacement is posted synchronously rather than dispatched.
    ///   Dispatching leaves a window in which the next keystroke reaches the
    ///   app before our backspaces do, and the delete count then eats a
    ///   character the user meant to keep. Posting a handful of events takes
    ///   microseconds, comfortably inside the tap's timeout.
    fileprivate func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        let passthrough = Unmanaged.passUnretained(event)

        // macOS disables a tap whose callback overran, and when the user
        // revokes permission. Neither should kill the app silently.
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            forget()
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            onTapDisabled?()
            return nil
        }

        // A click puts the caret somewhere the buffer knows nothing about, so
        // the buffer stops describing the text in front of it. Without this,
        // typing `\alpha`, clicking elsewhere and pressing space fired six
        // backspaces at the new position and ate the user's text.
        switch type {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown:
            // A click on the list picks from it, and moves no caret.
            if list != nil, let suggestionPanel, MainActor.assumeIsolated({
                suggestionPanel.contains(event.unflippedLocation)
            }) { return passthrough }
            if type == .leftMouseDown { draw { [point = event.unflippedLocation] in $0.lastClick = point } }
            forget()
            return passthrough
        default:
            break
        }

        guard type == .keyDown else { return passthrough }

        // Our own synthetic keystrokes come back around; ignore them or the
        // replacement feeds itself.
        if event.getIntegerValueField(.eventSourceUserData) == TextReplacer.syntheticMarker {
            return passthrough
        }

        // Per-app suppression, checked before anything is remembered: in an
        // excluded app no buffer accumulates, so a replacement there is not
        // declined late, it is structurally impossible. The cached answer is
        // used because this runs on every keystroke; the fresh one is taken
        // below, once, on the path that actually types.
        if suppression?.cached.isSuppressed == true {
            if !buffer.isEmpty { forget() }
            return passthrough
        }

        // An input method is still composing these keys: they are not text
        // yet, and space will pick a candidate rather than end a command.
        if inputMethod?.isActive == true {
            if !buffer.isEmpty { forget() }
            return passthrough
        }

        // Command and control chords are shortcuts, not text.
        if event.flags.contains(.maskCommand) || event.flags.contains(.maskControl) {
            forget()
            return passthrough
        }

        if listTakes(event) { return nil }

        // Tab is deliberately absent: it produces U+0009 and is handled below
        // as a terminator, not as navigation.
        switch Int(event.getIntegerValueField(.keyboardEventKeycode)) {
        case kVK_Delete:
            // Option-backspace deletes a whole word, and Command-backspace the
            // whole line, which the buffer has no way to model. The Command
            // case is already gone by here; this is the Option one. Forgetting
            // is the only honest answer, because guessing one character leaves
            // the delete count larger than the text actually in front of it.
            if event.flags.contains(.maskAlternate) {
                forget()
            } else {
                buffer.deleteBackward()
                // Going back is a second thought, so a hidden list may return.
                dismissed = false
                refreshList()
            }
            return passthrough
        case kVK_ForwardDelete:
            // Deletes ahead of the cursor, which the buffer does not model.
            forget()
            return passthrough
        case kVK_Return, kVK_ANSI_KeypadEnter, kVK_Escape,
             kVK_LeftArrow, kVK_RightArrow, kVK_UpArrow, kVK_DownArrow,
             kVK_Home, kVK_End, kVK_PageUp, kVK_PageDown:
            forget()
            return passthrough
        default:
            break
        }

        guard let typed = event.typedString(), !typed.isEmpty else {
            // Dead keys and input methods produce keystrokes we cannot model.
            // Forgetting is the safe response.
            forget()
            return passthrough
        }

        if typed.count == 1,
           let character = typed.first,
           TriggerDetector.terminators.contains(character) {
            return handleTerminator(character, passthrough: passthrough)
        }

        buffer.insert(typed)
        refreshList()
        return passthrough
    }

    private func handleTerminator(_ character: Character,
                                  passthrough: Unmanaged<CGEvent>) -> Unmanaged<CGEvent>? {
        // Options are read here, not captured at start: `handle` runs on the
        // main thread, so this is the same read the settings window writes, and
        // a switch flipped between two commands applies to the second one.
        switch TriggerDetector.outcome(buffer: buffer.text,
                                       terminator: character,
                                       options: Preferences.conversionOptions) {
        case .none:
            buffer.insert(String(character))
            refreshList()
            return passthrough

        case .replace(let replacement):
            forget()

            // A browser tab can change without the frontmost application
            // changing, so the cached answer above may describe the page the
            // user was on a moment ago. This is the last instant at which
            // asking again is still free of consequences.
            if let decision = suppression?.verified(), let reason = decision.reason {
                DispatchQueue.main.async { [weak self] in
                    self?.onNotice?("Left as you typed it \u{2014} \(reason.explanation).")
                }
                return passthrough
            }

            // The same last look for the input source, whose change arrives
            // as a notification that may not have been delivered yet.
            if inputMethod?.refresh() == true {
                return passthrough
            }

            TextReplacer.perform(replacement)
            if let notice = replacement.notice {
                // UI work must not run inside the callback.
                DispatchQueue.main.async { [weak self] in self?.onNotice?(notice) }
            }
            // Suppress the terminator: `replacement.insert` types it back, so
            // letting the original through would double it.
            return nil

        case .refuse(_, let reason):
            forget()
            DispatchQueue.main.async { [weak self] in self?.onNotice?(reason) }
            // The user's text is left exactly as they typed it.
            return passthrough
        }
    }
}

/// Must be a C function pointer, so context arrives through `refcon`.
private func eventTapCallback(proxy: CGEventTapProxy,
                              type: CGEventType,
                              event: CGEvent,
                              refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    guard let refcon else { return Unmanaged.passUnretained(event) }
    return Unmanaged<EventTapController>.fromOpaque(refcon)
        .takeUnretainedValue()
        .handle(type: type, event: event)
}

private extension CGEvent {
    /// The text this keystroke produces under the current keyboard layout.
    func typedString() -> String? {
        var length = 0
        var buffer = [UniChar](repeating: 0, count: 8)
        keyboardGetUnicodeString(maxStringLength: 8,
                                 actualStringLength: &length,
                                 unicodeString: &buffer)
        guard length > 0 else { return nil }
        return String(utf16CodeUnits: buffer, count: length)
    }
}
