import Foundation
import Testing

/// Runs the built `vibechecker-swift-index` over the index store of
/// `fixtures/swift/Basic` and checks the NDJSON it writes.
@Suite(.serialized)
struct IndexDumpTests {
    // swift-helper/Tests/IndexDumpTests/IndexDumpTests.swift -> repo root
    static let repoRoot = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    static let fixture = repoRoot.appendingPathComponent("fixtures/swift/Basic")

    struct RunResult {
        var status: Int32
        var lines: [[String: Any]]
        var stderr: String
    }

    // MARK: - Helpers

    /// The helper binary sits next to the test bundle in the products directory.
    static func helperBinary() throws -> URL {
        let fm = FileManager.default
        var candidates = [Bundle(for: BundleToken.self).bundleURL.deletingLastPathComponent()]
        for bundle in Bundle.allBundles where bundle.bundlePath.hasSuffix(".xctest") {
            candidates.append(bundle.bundleURL.deletingLastPathComponent())
        }
        for dir in candidates {
            let exe = dir.appendingPathComponent("vibechecker-swift-index")
            if fm.isExecutableFile(atPath: exe.path) { return exe }
        }
        throw TestFailure("vibechecker-swift-index not found near \(candidates.map(\.path))")
    }

    /// R13: `.build/out` (swiftbuild) or the legacy `.build/<triple>/debug/index/store`.
    static func findStore(in pkg: URL) -> URL? {
        let fm = FileManager.default
        let build = pkg.appendingPathComponent(".build")
        var candidates: [URL] = []
        if let entries = try? fm.contentsOfDirectory(atPath: build.path) {
            for entry in entries.sorted() {
                candidates.append(build.appendingPathComponent(entry).appendingPathComponent("debug/index/store"))
            }
        }
        candidates.append(build.appendingPathComponent("debug/index/store"))
        let out = build.appendingPathComponent("out")
        if fm.fileExists(atPath: out.appendingPathComponent("v5/units").path) {
            candidates.append(out)
        }
        return candidates.first { fm.fileExists(atPath: $0.appendingPathComponent("v5/units").path) }
    }

    static func ensureFixtureStore() throws -> URL {
        if let store = findStore(in: fixture) { return store }
        let result = try run("/usr/bin/env", ["swift", "build", "--build-tests"], cwd: fixture)
        guard result.status == 0, let store = findStore(in: fixture) else {
            throw TestFailure("could not build fixture index: \(result.stderr)")
        }
        return store
    }

    static func indexStoreLib() throws -> URL {
        let developer = try run("/usr/bin/xcode-select", ["-p"], cwd: fixture).stdout
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let lib = URL(fileURLWithPath: developer)
            .appendingPathComponent("Toolchains/XcodeDefault.xctoolchain/usr/lib/libIndexStore.dylib")
        guard FileManager.default.fileExists(atPath: lib.path) else {
            throw TestFailure("libIndexStore.dylib not found at \(lib.path)")
        }
        return lib
    }

    static func run(_ exe: String, _ args: [String], cwd: URL) throws -> (status: Int32, stdout: String, stderr: String) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: exe)
        process.arguments = args
        process.currentDirectoryURL = cwd
        let outPipe = Pipe(), errPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe
        try process.run()
        // Read both pipes concurrently so a large dump cannot block the child.
        var errData = Data()
        let errThread = Thread { errData = errPipe.fileHandleForReading.readDataToEndOfFile() }
        errThread.start()
        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        while !errThread.isFinished { usleep(1_000) }
        return (process.terminationStatus,
                String(decoding: outData, as: UTF8.self),
                String(decoding: errData, as: UTF8.self))
    }

    static func runHelper(store: String, lib: String, root: String) throws -> RunResult {
        let db = FileManager.default.temporaryDirectory
            .appendingPathComponent("vc-index-db-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: db) }
        let exe = try helperBinary()
        let raw = try run(exe.path, ["--store", store, "--lib", lib, "--db", db.path, "--root", root], cwd: fixture)
        var lines: [[String: Any]] = []
        for line in raw.stdout.split(separator: "\n") {
            let object = try JSONSerialization.jsonObject(with: Data(line.utf8))
            guard let dict = object as? [String: Any] else {
                throw TestFailure("not a JSON object: \(line)")
            }
            lines.append(dict)
        }
        return RunResult(status: raw.status, lines: lines, stderr: raw.stderr)
    }

    static func symbol(_ lines: [[String: Any]], name: String, fileSuffix: String) -> [String: Any]? {
        lines.first {
            $0["t"] as? String == "symbol" && $0["name"] as? String == name
                && ($0["file"] as? String)?.hasSuffix(fileSuffix) == true
        }
    }

    // MARK: - Tests

    @Test func dumpsSymbolsAndCallOccurrencesOfBasicFixture() throws {
        let store = try Self.ensureFixtureStore()
        let lib = try Self.indexStoreLib()
        let result = try Self.runHelper(store: store.path, lib: lib.path, root: Self.fixture.path)
        #expect(result.status == 0, "stderr: \(result.stderr)")

        let useCase = Self.symbol(result.lines, name: "PlaceOrderUseCase",
                                  fileSuffix: "Sources/Basic/Domain/PlaceOrderUseCase.swift")
        #expect(useCase != nil)
        #expect(useCase?["kind"] as? String == "struct")
        #expect(useCase?["line"] as? Int == 1)

        let load = try #require(Self.symbol(result.lines, name: "load()",
                                            fileSuffix: "Sources/Basic/Data/Cache.swift"))
        let warm = try #require(Self.symbol(result.lines, name: "warm()",
                                            fileSuffix: "Sources/Basic/Presentation/CheckoutViewModel.swift"))
        let loadUsr = try #require(load["usr"] as? String)
        let warmUsr = try #require(warm["usr"] as? String)

        let call = result.lines.first {
            $0["t"] as? String == "occ" && $0["usr"] as? String == loadUsr
                && ($0["roles"] as? [String])?.contains("call") == true
                && $0["containerUsr"] as? String == warmUsr
        }
        #expect(call != nil)
        #expect(call?["line"] as? Int == 15)
        #expect((call?["file"] as? String)?.hasSuffix("Presentation/CheckoutViewModel.swift") == true)
    }

    @Test func onlyEmitsFilesUnderRootAndUnitDates() throws {
        let store = try Self.ensureFixtureStore()
        let lib = try Self.indexStoreLib()
        let result = try Self.runHelper(store: store.path, lib: lib.path, root: Self.fixture.path)
        #expect(result.status == 0, "stderr: \(result.stderr)")

        let realRoot = Self.fixture.resolvingSymlinksInPath().path + "/"
        let files = result.lines.compactMap { $0["file"] as? String }
        #expect(!files.isEmpty)
        #expect(files.allSatisfy { $0.hasPrefix(realRoot) })

        let unit = result.lines.first {
            $0["t"] as? String == "unit"
                && ($0["file"] as? String)?.hasSuffix("Presentation/CheckoutViewModel.swift") == true
        }
        let indexedAt = try #require(unit?["indexedAt"] as? Double)
        #expect(indexedAt > 1_600_000_000_000)

        // OrderRepository implements OrderRepositorying: a baseOf occurrence with relatedUsr.
        let proto = try #require(Self.symbol(result.lines, name: "OrderRepositorying",
                                             fileSuffix: "Domain/OrderRepositorying.swift"))
        let repo = try #require(Self.symbol(result.lines, name: "OrderRepository",
                                            fileSuffix: "Data/OrderRepository.swift"))
        let base = result.lines.first {
            $0["t"] as? String == "occ" && $0["usr"] as? String == proto["usr"] as? String
                && ($0["roles"] as? [String])?.contains("baseOf") == true
                && $0["relatedUsr"] as? String == repo["usr"] as? String
        }
        #expect(base != nil)
    }

    /// `extension Foo: P` -> the `extendedBy` occurrence of Foo and the `baseOf` occurrence
    /// of P both relate to the extension symbol, so the consumer can map the conformance to Foo.
    @Test func extensionConformanceRelatesTheExtension() throws {
        let fm = FileManager.default
        let pkg = fm.temporaryDirectory.appendingPathComponent("vc-ext-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: pkg) }
        let sources = pkg.appendingPathComponent("Sources/Ext")
        try fm.createDirectory(at: sources, withIntermediateDirectories: true)
        try """
        // swift-tools-version:5.10
        import PackageDescription
        let package = Package(name: "Ext", targets: [.target(name: "Ext")])

        """.write(to: pkg.appendingPathComponent("Package.swift"), atomically: true, encoding: .utf8)
        try "protocol P {}\nstruct Foo {}\n"
            .write(to: sources.appendingPathComponent("A.swift"), atomically: true, encoding: .utf8)
        try "extension Foo: P {\n    func f() {}\n}\n"
            .write(to: sources.appendingPathComponent("B.swift"), atomically: true, encoding: .utf8)
        let build = try Self.run("/usr/bin/env", ["swift", "build"], cwd: pkg)
        guard build.status == 0, let store = Self.findStore(in: pkg) else {
            throw TestFailure("could not build extension package: \(build.stderr)")
        }
        let lib = try Self.indexStoreLib()
        let result = try Self.runHelper(store: store.path, lib: lib.path, root: pkg.path)
        #expect(result.status == 0, "stderr: \(result.stderr)")

        let foo = try #require(Self.symbol(result.lines, name: "Foo", fileSuffix: "Sources/Ext/A.swift"))
        let proto = try #require(Self.symbol(result.lines, name: "P", fileSuffix: "Sources/Ext/A.swift"))
        let ext = try #require(result.lines.first {
            $0["t"] as? String == "symbol" && $0["kind"] as? String == "extension"
                && ($0["file"] as? String)?.hasSuffix("Sources/Ext/B.swift") == true
        })
        let extUsr = try #require(ext["usr"] as? String)
        let occs = result.lines.filter { $0["t"] as? String == "occ" }
        let extended = occs.first {
            $0["usr"] as? String == foo["usr"] as? String
                && ($0["roles"] as? [String])?.contains("extendedBy") == true
        }
        #expect(extended?["relatedUsr"] as? String == extUsr)
        let base = occs.first {
            $0["usr"] as? String == proto["usr"] as? String
                && ($0["roles"] as? [String])?.contains("baseOf") == true
        }
        #expect(base?["relatedUsr"] as? String == extUsr)
    }

    @Test func reportsErrorLineAndExitOneOnBadStore() throws {
        let lib = try Self.indexStoreLib()
        let result = try Self.runHelper(store: "/nonexistent/vibechecker/store", lib: lib.path,
                                        root: Self.fixture.path)
        #expect(result.status == 1)
        #expect(result.lines.count == 1)
        #expect(result.lines.first?["t"] as? String == "error")
        #expect((result.lines.first?["message"] as? String)?.isEmpty == false)
    }
}

private final class BundleToken {}

struct TestFailure: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}
