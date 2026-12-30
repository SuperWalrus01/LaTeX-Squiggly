import LaTeXUnicode

/// The commands that could finish the one being typed, found by command or by
/// everyday name, and what accepting one does to the text.
public enum CommandCompletion {

    public struct Item: Equatable, Sendable {
        /// The command without its backslash, `cup`.
        public let command: String
        /// What the list shows for it, `∪`.
        public let glyph: String
        /// What accepting it types: the symbol, or `\frac{` for a structure.
        public let insert: String
        /// The everyday name that matched, `union`, or nil when the command did.
        public var name: String?

        /// A structure still needs its arguments, so its command is typed as
        /// far as the first brace and converted on space as usual.
        public var isStructure: Bool { insert.hasPrefix("\\") }
    }

    // MARK: What is being typed

    /// The command being typed at the end of `buffer`, `al` for `x = \al`, or
    /// nil when there is none, or when the run it sits in is not LaTeX.
    public static func partialCommand(in buffer: String) -> String? {
        let run = buffer[(buffer.lastIndex(where: \.isWhitespace).map(buffer.index(after:))
                          ?? buffer.startIndex)...]
        guard let backslash = run.lastIndex(of: "\\") else { return nil }
        let typed = run[run.index(after: backslash)...]
        guard !typed.isEmpty, typed.allSatisfy({ $0.isASCII && $0.isLetter }) else { return nil }

        // A file path: `C:\Users\me`, `\\server\in`, or anything after a
        // command nobody defined. Space would otherwise put a symbol in it.
        let start = run.prefix(3)
        if start.hasPrefix("\\\\") { return nil }
        if start.count == 3, start.first!.isLetter, start.dropFirst() == ":\\" { return nil }
        for piece in run[..<backslash].split(separator: "\\", omittingEmptySubsequences: false).dropFirst() {
            let name = String(piece.prefix { $0.isASCII && $0.isLetter })
            if !name.isEmpty, !KnownCommands.isKnown(name) { return nil }
        }
        return String(typed)
    }

    // MARK: Finding matches

    /// Up to `limit` matches, best first: the exact command, commands starting
    /// with what was typed, then everyday names. An everyday name typed in
    /// full goes ahead of commands that only start the same way.
    public static func items(for typed: String, limit: Int = 5) -> [Item] {
        guard !typed.isEmpty else { return [] }

        var found = catalogue.filter { $0.item.command.hasPrefix(typed) }.sorted { a, b in
            let (x, y) = (a.item.command, b.item.command)
            if (x == typed) != (y == typed) { return x == typed }
            if a.rank != b.rank { return a.rank < b.rank }
            if x.count != y.count { return x.count < y.count }
            return x < y
        }.map(\.item)

        // One letter matches the start of too many words to mean anything.
        guard typed.count > 1 else { return Array(found.prefix(limit)) }

        let query = typed.lowercased()
        var glyphs = Set(found.map(\.glyph))
        let named = catalogue.compactMap { entry in
            match(query, in: entry).map { (entry: entry, name: $0.name, quality: $0.quality) }
        }.sorted { a, b in
            if a.quality != b.quality { return a.quality < b.quality }
            if a.entry.rank != b.entry.rank { return a.entry.rank < b.entry.rank }
            if a.name.count != b.name.count { return a.name.count < b.name.count }
            return a.entry.item.command < b.entry.item.command
        }
        var exact: Item?
        for match in named where glyphs.insert(match.entry.item.glyph).inserted {
            var item = match.entry.item
            item.name = match.name
            if match.quality == 0, exact == nil, found.first?.command != typed {
                exact = item
            } else {
                found.append(item)
            }
        }
        if let exact { found.insert(exact, at: 0) }
        return Array(found.prefix(limit))
    }

    // MARK: Accepting

    /// What to delete and type when `item` is accepted for `typed` at the end
    /// of `buffer`. `terminator` is a space, or empty for Tab and Return.
    ///
    /// With a space, the finished command is offered to the trigger rules
    /// first, so `\sqrt\al` converts whole, exactly as `\sqrt\alpha` does.
    public static func replacement(accepting item: Item, typed: String, buffer: String,
                                   terminator: String,
                                   options: ConversionOptions = .default) -> Replacement {
        let typedCount = typed.count + 1
        if item.isStructure {
            return Replacement(deleteCount: typedCount, insert: item.insert, notice: nil)
        }
        if let character = terminator.first {
            let completed = String(buffer.dropLast(typed.count)) + item.command
            if case .replace(let whole) = TriggerDetector.outcome(buffer: completed,
                                                                  terminator: character,
                                                                  options: options) {
                return Replacement(deleteCount: whole.deleteCount - item.command.count + typed.count,
                                   insert: whole.insert, notice: whole.notice)
            }
        }
        return Replacement(deleteCount: typedCount, insert: item.insert + terminator, notice: nil)
    }

    // MARK: The catalogue

    private struct Entry {
        let item: Item
        let rank: Int
        /// Each name, with the text from each of its words on, squashed:
        /// `less than` is found by `lessthan` and by `than`.
        let names: [(name: String, starts: [String])]
    }

    /// Ranked ahead of the alphabet, so `\al` offers alpha before aleph. The
    /// iPhone keyboard uses the same order.
    private static let common = [
        "alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi",
        "sigma", "phi", "omega", "infty", "sum", "int", "frac", "sqrt", "partial",
        "nabla", "pm", "times", "cdot", "leq", "geq", "neq", "approx", "to",
        "rightarrow", "in", "subset", "cup", "cap", "forall", "exists", "Delta",
        "Sigma", "Omega", "text", "mathbb",
    ]

    private static let structures = [
        ("frac", "a∕b"), ("sqrt", "√"), ("binom", "C(n, k)"), ("text", "text"), ("mathbb", "ℝ…"),
    ]

    private static let catalogue: [Entry] = {
        let ranks = Dictionary(uniqueKeysWithValues: common.enumerated().map { ($1, $0) })
        func entry(_ command: String, _ glyph: String, _ insert: String, unicodeName: String?) -> Entry {
            let all = (EverydayNames.names[command] ?? []) + (unicodeName.map { [$0] } ?? [])
            return Entry(item: Item(command: command, glyph: glyph, insert: insert),
                         rank: ranks[command] ?? .max,
                         names: all.map { name in
                             let words = name.split { !$0.isLetter }
                             return (name, words.indices.map { words[$0...].joined() })
                         })
        }
        return SymbolTable.entries.map {
            entry($0.command, $0.glyph, $0.glyph, unicodeName: readableName(of: $0))
        } + TextOperators.operators.sorted { $0.key < $1.key }.map {
            entry($0.key, $0.value, $0.value, unicodeName: nil)
        } + structures.map {
            entry($0.0, $0.1, "\\\($0.0){", unicodeName: nil)
        }
    }()

    /// The Unicode name as a person would say it, or nil when it only says
    /// which letter it is.
    private static func readableName(of entry: SymbolEntry) -> String? {
        let name = entry.unicodeName.lowercased()
        if entry.category.hasPrefix("Greek") || name.contains("letter")
            || name.contains("double-struck") { return nil }
        if name.hasPrefix("n-ary ") { return "big " + name.dropFirst(6) }
        if name.hasPrefix("mathematical ") { return String(name.dropFirst(13)) }
        return name
    }

    /// 0 for a whole name, 1 for the start of one, 2 for the start of a later
    /// word in one.
    private static func match(_ query: String, in entry: Entry) -> (name: String, quality: Int)? {
        var best: (name: String, quality: Int)?
        for (name, starts) in entry.names {
            for (index, text) in starts.enumerated() where text.hasPrefix(query) {
                let quality = index > 0 ? 2 : (text == query ? 0 : 1)
                if quality < best?.quality ?? .max { best = (name, quality) }
            }
        }
        return best
    }
}
