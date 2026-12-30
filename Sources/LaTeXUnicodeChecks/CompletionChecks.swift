import InputTracking
import LaTeXUnicode

func runCompletionChecks(_ c: Checker) {
    func commands(_ typed: String) -> [String] {
        CommandCompletion.items(for: typed).map(\.command)
    }

    // MARK: What is being typed

    c.equal(CommandCompletion.partialCommand(in: "x = \\al"), "al", "the command at the caret")
    c.equal(CommandCompletion.partialCommand(in: "A\\cu"), "cu", "a command straight after a letter")
    c.equal(CommandCompletion.partialCommand(in: "\\frac{\\al"), "al", "a command inside another")
    c.equal(CommandCompletion.partialCommand(in: "C:\\x \\al"), "al", "a path earlier in the line")
    c.isNil(CommandCompletion.partialCommand(in: "\\"), "a lone backslash offers nothing")
    c.isNil(CommandCompletion.partialCommand(in: "\\alpha "), "a finished command offers nothing")
    c.isNil(CommandCompletion.partialCommand(in: "\\frac{"), "an argument is not a command")
    c.isNil(CommandCompletion.partialCommand(in: "C:\\Users\\me"), "a drive path is not LaTeX")
    c.isNil(CommandCompletion.partialCommand(in: "C:\\in"), "even its first folder")
    c.isNil(CommandCompletion.partialCommand(in: "\\\\server\\in"), "nor is a network path")
    c.isNil(CommandCompletion.partialCommand(in: "sers\\kjones\\me"), "nor the end of a long path")

    // MARK: Matches

    c.equal(commands("al").first, "alpha", "common commands come first")
    c.equal(commands("in").first, "in", "an exact command comes first")
    c.expect(commands("in").contains("int"), "\\in still offers \\int")
    c.equal(commands("union").first, "cup", "union finds \\cup")
    c.equal(commands("intersection").first, "cap", "intersection finds \\cap")
    c.equal(commands("realnumbers").first, "R", "names are typed as one word")
    c.equal(commands("lessthan").first, "leq", "part of a name is enough")
    c.equal(commands("Union").first, "cup", "names ignore case")
    c.equal(commands("cup").first, "cup", "a command beats a name")
    c.equal(CommandCompletion.items(for: "union").first?.name, "union", "the name that matched is shown")
    c.isNil(CommandCompletion.items(for: "al").first?.name, "a command match shows no name")
    c.equal(commands("xyz"), [], "nonsense offers nothing")
    c.equal(commands(""), [], "nothing typed offers nothing")
    c.expect(commands("s").count == 5, "the list is short")
    for command in EverydayNames.names.keys {
        c.expect(KnownCommands.isKnown(command), "\\\(command) has an everyday name and exists")
    }

    // MARK: Accepting

    func accept(_ buffer: String, _ terminator: String) -> String? {
        guard let typed = CommandCompletion.partialCommand(in: buffer),
              let item = CommandCompletion.items(for: typed).first else { return nil }
        let r = CommandCompletion.replacement(accepting: item, typed: typed, buffer: buffer,
                                              terminator: terminator)
        return String(buffer.dropLast(r.deleteCount)) + r.insert
    }
    c.equal(accept("a \\al", " "), "a α ", "space types the symbol and a space")
    c.equal(accept("a \\al", ""), "a α", "Tab and Return type the symbol alone")
    c.equal(accept("A \\union", " "), "A ∪ ", "a name is replaced whole")
    c.equal(accept("\\fr", " "), "\\frac{", "a structure opens its first brace")
    c.equal(accept("\\frac{\\al", ""), "\\frac{α", "inside an argument, only the command changes")
    c.equal(accept("\\sqrt\\al", " "), "√α ", "a run converts whole on space")
    c.equal(accept("\\int_\\al", " "), "\\int_α ", "without a script form, only the command changes")

    // MARK: Keys

    func press(_ buffer: String, _ keys: SuggestionList.Key..., shift: Bool = false) -> SuggestionList.Action? {
        guard var list = SuggestionList(buffer: buffer) else { return nil }
        return keys.map { list.decide($0, shift: shift) }.last
    }
    c.expect(SuggestionList(buffer: "\\box") == nil, "nothing matching, no list")
    c.expect(SuggestionList(buffer: "C:\\Users\\in") == nil, "no list in a file path")
    let keys: [(SuggestionList.Action?, SuggestionList.Action, String)] = [
        (press("\\al", .space), .insert(space: true), "space inserts, and types a space"),
        (press("\\al", .tab), .insert(space: false), "Tab inserts"),
        (press("\\al", .enter), .insert(space: false), "Return inserts"),
        (press("\\al", .enter, shift: true), .pass, "Shift-Return is still a new line"),
        (press("\\al", .escape), .hide, "Esc hides"),
        (press("\\alpha", .space), .pass, "a finished command takes the usual path"),
        (press("\\alpha", .enter), .insert(space: false), "but Return converts it"),
        (press("\\frac", .space), .insert(space: true), "a finished structure opens its brace"),
        (press("\\n", .space), .pass, "one letter and a space is left alone"),
        (press("\\n", .enter), .pass, "one letter and Return is left alone"),
        (press("\\n", .tab), .insert(space: false), "one letter and Tab inserts"),
        (press("\\n", .down, .space), .insert(space: true), "a chosen row inserts after one letter"),
    ]
    for (got, want, name) in keys { c.expect(got == want, name) }
    if var list = SuggestionList(buffer: "\\in") {
        c.expect(list.decide(.up) == .moved, "the arrows move")
        c.expect(list.index == list.items.count - 1, "up from the first row is the last")
        _ = list.decide(.down)
        c.expect(list.index == 0, "and down again is the first")
    }
}
