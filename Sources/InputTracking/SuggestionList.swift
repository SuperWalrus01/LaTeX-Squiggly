/// The list while it is open: what was typed, the matches, and which row is
/// highlighted. Drawing it is the app's business; what each key means is here,
/// where the check suite can reach it. `decide` in chrome/content/completion.js
/// follows the same rules.
public struct SuggestionList: Equatable, Sendable {

    public enum Key: Sendable { case up, down, tab, enter, space, escape }

    public enum Action: Equatable, Sendable {
        /// The highlight moved; draw the list again.
        case moved
        case hide
        /// Insert the highlighted row, and a space after it for `true`.
        case insert(space: Bool)
        /// The key keeps its usual meaning.
        case pass
    }

    public let typed: String
    public let items: [CommandCompletion.Item]
    public private(set) var index = 0
    /// Set by the arrow keys: the row was chosen, not only offered.
    public private(set) var moved = false

    /// The list for what is at the end of `buffer`, or nil when there is
    /// nothing to offer.
    public init?(buffer: String, limit: Int = 5) {
        guard let typed = CommandCompletion.partialCommand(in: buffer) else { return nil }
        let items = CommandCompletion.items(for: typed, limit: limit)
        guard !items.isEmpty else { return nil }
        self.typed = typed
        self.items = items
    }

    public var selected: CommandCompletion.Item { items[index] }

    public mutating func select(_ row: Int) {
        guard items.indices.contains(row) else { return }
        index = row
        moved = true
    }

    /// What a key does while the list is open. Shift keeps every key's usual
    /// meaning but Esc's, so Shift-Return is still a new line.
    public mutating func decide(_ key: Key, shift: Bool = false) -> Action {
        if key == .escape { return .hide }
        guard !shift else { return .pass }
        switch key {
        case .up, .down:
            select((index + (key == .down ? 1 : items.count - 1)) % items.count)
            return .moved
        case .tab:
            return .insert(space: false)
        case .space, .enter, .escape:
            let exact = !moved && selected.command == typed
            // A finished command and a space is what the trigger rules have
            // always converted, scripts, fractions and all.
            if key == .space, exact, !selected.isStructure { return .pass }
            // One letter is not enough to mean a symbol: `\n ` is common in code.
            if typed.count < 2, !moved, !exact { return .pass }
            return .insert(space: key == .space)
        }
    }
}
