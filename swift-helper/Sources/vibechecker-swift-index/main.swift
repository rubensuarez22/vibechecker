// vibechecker-swift-index: dumps an Xcode/SwiftPM index store as NDJSON.
//
// Usage: vibechecker-swift-index --store <dir> --lib <libIndexStore.dylib> --db <tmpdir> --root <projectRoot>
//
// Lines (one JSON object each, stdout):
//   {"t":"symbol","usr","name","kind","file","line","parentUsr"?,"implicit"?}
//   {"t":"occ","usr","file","line","roles":[…],"containerUsr"?,"relatedUsr"?}
//   {"t":"unit","file","indexedAt"}        epoch milliseconds of the file's latest unit
//   {"t":"error","message"}                then exit 1
//
// Only `.swift` files under the real path of --root are read (hidden folders,
// DerivedData, Pods and node_modules are skipped). `occ` lines are limited to
// symbols that have a `symbol` line, so references into the SDK are dropped.
// `relatedUsr` is the baseOf / overrideOf / extendedBy relation (in that order).

import Foundation
import IndexStoreDB

struct HelperError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

// MARK: - Arguments

struct Options {
    var store: String
    var lib: String
    var db: String
    var root: String

    static let usage = "usage: vibechecker-swift-index --store <dir> --lib <libIndexStore.dylib> --db <tmpdir> --root <projectRoot>"

    static func parse(_ args: [String]) throws -> Options {
        var values: [String: String] = [:]
        var i = 0
        while i < args.count {
            let key = args[i]
            guard ["--store", "--lib", "--db", "--root"].contains(key), i + 1 < args.count else {
                throw HelperError("unexpected argument '\(key)'. \(usage)")
            }
            values[key] = args[i + 1]
            i += 2
        }
        guard let store = values["--store"], let lib = values["--lib"],
              let db = values["--db"], let root = values["--root"] else {
            throw HelperError("missing arguments. \(usage)")
        }
        return Options(store: store, lib: lib, db: db, root: root)
    }
}

// MARK: - NDJSON output

/// Writes NDJSON to stdout. Lines are buffered by stdio and flushed after each file.
enum Out {
    static func line(_ fields: [(String, JSONValue)]) {
        var s = "{"
        for (i, (key, value)) in fields.enumerated() {
            if i > 0 { s += "," }
            s += quote(key)
            s += ":"
            s += value.encoded
        }
        s += "}\n"
        fputs(s, stdout)
    }

    static func flush() { fflush(stdout) }

    static func quote(_ text: String) -> String {
        var s = "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": s += "\\\""
            case "\\": s += "\\\\"
            case "\n": s += "\\n"
            case "\r": s += "\\r"
            case "\t": s += "\\t"
            case _ where scalar.value < 0x20:
                s += String(format: "\\u%04x", scalar.value)
            default: s.unicodeScalars.append(scalar)
            }
        }
        return s + "\""
    }
}

enum JSONValue {
    case string(String)
    case int(Int)
    case bool(Bool)
    case strings([String])

    var encoded: String {
        switch self {
        case .string(let v): return Out.quote(v)
        case .int(let v): return String(v)
        case .bool(let v): return v ? "true" : "false"
        case .strings(let v): return "[" + v.map(Out.quote).joined(separator: ",") + "]"
        }
    }
}

// MARK: - Names

let roleNames: [(SymbolRole, String)] = [
    (.declaration, "declaration"), (.definition, "definition"), (.reference, "reference"),
    (.read, "read"), (.write, "write"), (.call, "call"), (.dynamic, "dynamic"),
    (.addressOf, "addressOf"), (.implicit, "implicit"),
    (.childOf, "childOf"), (.baseOf, "baseOf"), (.overrideOf, "overrideOf"),
    (.receivedBy, "receivedBy"), (.calledBy, "calledBy"), (.extendedBy, "extendedBy"),
    (.accessorOf, "accessorOf"), (.containedBy, "containedBy"), (.ibTypeOf, "ibTypeOf"),
    (.specializationOf, "specializationOf"),
]

func names(of roles: SymbolRole) -> [String] {
    roleNames.compactMap { roles.contains($0.0) ? $0.1 : nil }
}

/// `IndexSymbolKind` case name, e.g. `struct`, `instanceMethod`, `constructor`.
func kindName(_ kind: IndexSymbolKind) -> String { "\(kind)" }

let accessorSubKinds: Set<IndexSymbolSubKind> = [
    .accessorGetter, .accessorSetter, .swiftAccessorWillSet, .swiftAccessorDidSet,
    .swiftAccessorAddressor, .swiftAccessorMutableAddressor,
]

/// Definitions that get a `symbol` line. Parameters and compiler-made accessors
/// are left out; implicit initializers stay (the consumer needs them for `creates`).
func isMapSymbol(_ occ: SymbolOccurrence) -> Bool {
    guard occ.roles.contains(.definition) || occ.roles.contains(.declaration) else { return false }
    if occ.symbol.kind == .parameter { return false }
    if occ.roles.contains(.implicit) && accessorSubKinds.contains(occ.symbol.subKind) { return false }
    return true
}

func firstRelated(_ occ: SymbolOccurrence, _ roles: [SymbolRole]) -> String? {
    for role in roles {
        if let rel = occ.relations.first(where: { $0.roles.contains(role) }) { return rel.symbol.usr }
    }
    return nil
}

// MARK: - Files

func realPath(_ path: String) -> String {
    guard let resolved = realpath(path, nil) else {
        return (path as NSString).standardizingPath
    }
    defer { free(resolved) }
    return String(cString: resolved)
}

let skippedDirs: Set<String> = ["DerivedData", "Pods", "node_modules", "Carthage"]

/// `.swift` files under `root` (already a real path), sorted.
func swiftFiles(under root: String) -> [String] {
    let rootURL = URL(fileURLWithPath: root, isDirectory: true)
    guard let walker = FileManager.default.enumerator(
        at: rootURL,
        includingPropertiesForKeys: [.isDirectoryKey, .isRegularFileKey],
        options: [.skipsHiddenFiles]
    ) else { return [] }
    let prefix = root.hasSuffix("/") ? root : root + "/"
    var files: [String] = []
    for case let url as URL in walker {
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isRegularFileKey])
        if values?.isDirectory == true {
            if skippedDirs.contains(url.lastPathComponent) { walker.skipDescendants() }
            continue
        }
        if values?.isRegularFile == true, url.pathExtension == "swift" {
            let file = realPath(url.path)
            if file.hasPrefix(prefix) { files.append(file) }
        }
    }
    return files.sorted()
}

// MARK: - Dump

func dump(_ options: Options) throws {
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: options.store, isDirectory: &isDir), isDir.boolValue else {
        throw HelperError("index store not found: \(options.store)")
    }
    guard FileManager.default.fileExists(atPath: options.root, isDirectory: &isDir), isDir.boolValue else {
        throw HelperError("project root not found: \(options.root)")
    }
    let library: IndexStoreLibrary
    do {
        library = try IndexStoreLibrary(dylibPath: options.lib)
    } catch {
        throw HelperError("cannot load libIndexStore at \(options.lib): \(error)")
    }
    let index: IndexStoreDB
    do {
        index = try IndexStoreDB(storePath: options.store, databasePath: options.db,
                                 library: library, waitUntilDoneInitializing: true)
    } catch {
        throw HelperError("cannot open index store \(options.store): \(error)")
    }

    let root = realPath(options.root)
    let files = swiftFiles(under: root)

    // Pass 1: symbols and unit dates.
    var mapUSRs = Set<String>()
    for file in files {
        for occ in index.symbolOccurrences(inFilePath: file) where isMapSymbol(occ) {
            guard mapUSRs.insert(occ.symbol.usr).inserted else { continue }
            var fields: [(String, JSONValue)] = [
                ("t", .string("symbol")), ("usr", .string(occ.symbol.usr)),
                ("name", .string(occ.symbol.name)), ("kind", .string(kindName(occ.symbol.kind))),
                ("file", .string(file)), ("line", .int(occ.location.line)),
            ]
            if let parent = firstRelated(occ, [.childOf]) { fields.append(("parentUsr", .string(parent))) }
            if occ.roles.contains(.implicit) { fields.append(("implicit", .bool(true))) }
            Out.line(fields)
        }
        if let date = index.dateOfLatestUnitFor(filePath: file) {
            Out.line([("t", .string("unit")), ("file", .string(file)),
                      ("indexedAt", .int(Int((date.timeIntervalSince1970 * 1000).rounded())))])
        }
        Out.flush()
    }

    // Pass 2: occurrences of map symbols.
    for file in files {
        for occ in index.symbolOccurrences(inFilePath: file).sorted()
        where mapUSRs.contains(occ.symbol.usr) {
            var fields: [(String, JSONValue)] = [
                ("t", .string("occ")), ("usr", .string(occ.symbol.usr)),
                ("file", .string(file)), ("line", .int(occ.location.line)),
                ("roles", .strings(names(of: occ.roles))),
            ]
            if let container = firstRelated(occ, [.calledBy, .containedBy]) {
                fields.append(("containerUsr", .string(container)))
            }
            // extendedBy -> the extension symbol, so `extension Foo: P` maps back to Foo.
            if let related = firstRelated(occ, [.baseOf, .overrideOf, .extendedBy]) {
                fields.append(("relatedUsr", .string(related)))
            }
            Out.line(fields)
        }
        Out.flush()
    }
}

do {
    try dump(try Options.parse(Array(CommandLine.arguments.dropFirst())))
    Out.flush()
    exit(0)
} catch {
    Out.line([("t", .string("error")), ("message", .string("\(error)"))])
    Out.flush()
    exit(1)
}
