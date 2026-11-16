import AppKit
import Darwin

// MARK: - Paths and config

enum Paths {
    static let configFile = ("~/.config/redline/menubar.json" as NSString).expandingTildeInPath
    static let logsDir = ("~/Library/Logs/redline" as NSString).expandingTildeInPath

    static func expand(_ path: String) -> String {
        (path as NSString).expandingTildeInPath
    }

    static func abbreviate(_ path: String) -> String {
        (path as NSString).abbreviatingWithTildeInPath
    }
}

struct MenubarConfig: Sendable {
    static let defaultRoots = ["~/dev"]
    static let defaultText = """
    {
      "roots": ["~/dev"],
      "node": null,
      "cli": null
    }

    """

    var roots: [String] = MenubarConfig.defaultRoots
    var node: String?
    var cli: String?
    var problem: String?

    var expandedRoots: [String] { roots.map(Paths.expand) }

    var rootsLabel: String { roots.joined(separator: ", ") }

    var nodePath: String? {
        if let node, !node.isEmpty { return Paths.expand(node) }
        return Bundle.main.object(forInfoDictionaryKey: "RedlineNodePath") as? String
    }

    var cliPath: String? {
        if let cli, !cli.isEmpty { return Paths.expand(cli) }
        return Bundle.main.object(forInfoDictionaryKey: "RedlineCLIPath") as? String
    }

    var toolProblems: [String] {
        let fm = FileManager.default
        return Self.missing("Node.js", key: "node", path: nodePath, present: fm.isExecutableFile(atPath:))
            + Self.missing("redline CLI", key: "cli", path: cliPath, present: fm.fileExists(atPath:))
    }

    private static func missing(_ label: String, key: String, path: String?, present: (String) -> Bool) -> [String] {
        if let path, !path.isEmpty, present(path) { return [] }
        let at = path.flatMap { $0.isEmpty ? nil : " at \(Paths.abbreviate($0))" } ?? ""
        return [
            "\(label) not found\(at).",
            "Set \"\(key)\" in \(Paths.abbreviate(Paths.configFile)), then click Refresh."
        ]
    }

    static func load() -> MenubarConfig {
        let fm = FileManager.default
        if !fm.fileExists(atPath: Paths.configFile) {
            try? fm.createDirectory(
                atPath: (Paths.configFile as NSString).deletingLastPathComponent,
                withIntermediateDirectories: true
            )
            try? defaultText.write(toFile: Paths.configFile, atomically: true, encoding: .utf8)
            return MenubarConfig()
        }
        var config = MenubarConfig()
        guard let data = fm.contents(atPath: Paths.configFile),
              let object = try? JSONSerialization.jsonObject(with: data),
              let dict = object as? [String: Any] else {
            config.problem = "Settings file is not valid JSON. Click Edit settings… to fix it."
            return config
        }
        if let roots = dict["roots"] as? [String], !roots.isEmpty {
            config.roots = roots
        } else if dict["roots"] != nil {
            config.problem = "Set \"roots\" in settings to a list of folders, e.g. [\"~/dev\"]."
        }
        config.node = dict["node"] as? String
        config.cli = dict["cli"] as? String
        return config
    }
}

// MARK: - Discovery and scanning

struct ServerInfo: Sendable {
    let pid: Int32
    let port: Int
    let url: String
}

struct RepoStatus: Sendable {
    let path: String
    var name: String
    let changes: Int
    let server: ServerInfo?
    let error: String?

    var isInteresting: Bool { server != nil || (error == nil && changes > 0) }
}

final class ResultBox: @unchecked Sendable {

    private let lock = NSLock()
    private var items: [RepoStatus?]

    init(count: Int) {
        items = Array(repeating: nil, count: count)
    }

    func set(_ index: Int, _ value: RepoStatus) {
        lock.lock()
        items[index] = value
        lock.unlock()
    }

    func values() -> [RepoStatus] {
        lock.lock()
        defer { lock.unlock() }
        return items.compactMap { $0 }
    }

}

enum Discovery {
    static let maxDepth = 4
    static let skippedNames: Set<String> = ["node_modules", "vendor", "tmp"]

    static func findRepos(roots: [String]) -> [String] {
        var found = Set<String>()
        for root in roots {
            let url = URL(fileURLWithPath: root).standardizedFileURL
            walk(url, depth: 0, into: &found)
        }
        return found.sorted()
    }

    private static func walk(_ dir: URL, depth: Int, into found: inout Set<String>) {
        let fm = FileManager.default
        if fm.fileExists(atPath: dir.appendingPathComponent(".git").path) {
            found.insert(dir.path)
            return
        }
        guard depth < maxDepth else { return }
        let keys: [URLResourceKey] = [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
        guard let children = try? fm.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: keys,
            options: [.skipsHiddenFiles]
        ) else { return }
        for child in children {
            let name = child.lastPathComponent
            if name.hasPrefix(".") || skippedNames.contains(name) { continue }
            guard let values = try? child.resourceValues(forKeys: Set(keys)),
                  values.isDirectory == true,
                  values.isSymbolicLink != true,
                  values.isPackage != true else { continue }
            walk(child, depth: depth + 1, into: &found)
        }
    }
}

enum Scanner {
    static let gitTimeout: TimeInterval = 30

    static func scan(_ repos: [String]) -> [RepoStatus] {
        let box = ResultBox(count: repos.count)
        DispatchQueue.concurrentPerform(iterations: repos.count) { index in
            box.set(index, status(of: repos[index]))
        }
        return withDisplayNames(box.values())
    }

    static func withDisplayNames(_ statuses: [RepoStatus]) -> [RepoStatus] {
        var counts: [String: Int] = [:]
        for status in statuses { counts[status.name, default: 0] += 1 }
        return statuses.map { status in
            guard counts[status.name, default: 0] > 1 else { return status }
            var copy = status
            let parent = (status.path as NSString).deletingLastPathComponent
            copy.name = "\((parent as NSString).lastPathComponent)/\(status.name)"
            return copy
        }
    }

    static func status(of repo: String) -> RepoStatus {
        let name = (repo as NSString).lastPathComponent
        let server = readServer(repo)
        switch gitStatus(repo) {
        case .success(let data):
            return RepoStatus(path: repo, name: name, changes: countChanges(data), server: server, error: nil)
        case .failure(let message):
            return RepoStatus(path: repo, name: name, changes: 0, server: server, error: message.text)
        }
    }

    struct GitError: Error {
        let text: String
    }

    static func gitStatus(_ repo: String) -> Result<Data, GitError> {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = [
            "--no-optional-locks", "-C", repo,
            "status", "--porcelain=v1", "--untracked-files=all", "-z"
        ]
        var env = ProcessInfo.processInfo.environment
        env["GIT_OPTIONAL_LOCKS"] = "0"
        env["GIT_TERMINAL_PROMPT"] = "0"
        process.environment = env
        let out = Pipe()
        let err = Pipe()
        process.standardOutput = out
        process.standardError = err
        process.standardInput = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            return .failure(GitError(text: error.localizedDescription))
        }
        let pid = process.processIdentifier
        let watchdog = DispatchWorkItem { kill(pid, SIGKILL) }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + gitTimeout, execute: watchdog)
        let errReader = DispatchQueue(label: "redline.git.stderr")
        nonisolated(unsafe) var errData = Data()
        errReader.async { errData = err.fileHandleForReading.readDataToEndOfFile() }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        watchdog.cancel()
        errReader.sync {}
        guard process.terminationStatus == 0 else {
            let message = String(decoding: errData, as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return .failure(GitError(text: message.isEmpty ? "git exited with \(process.terminationStatus)" : message))
        }
        return .success(data)
    }

    static func countChanges(_ data: Data) -> Int {
        let entries = data.split(separator: 0, omittingEmptySubsequences: true)
        var count = 0
        var index = 0
        while index < entries.count {
            let entry = Array(entries[index])
            index += 1
            guard entry.count >= 4 else { continue }
            let x = entry[0], y = entry[1]
            if x == UInt8(ascii: "R") || x == UInt8(ascii: "C") || y == UInt8(ascii: "R") || y == UInt8(ascii: "C") {
                index += 1
            }
            let path = String(decoding: entry[3...], as: UTF8.self)
            if path == ".redline" || path.hasPrefix(".redline/") { continue }
            count += 1
        }
        return count
    }

    static func readServer(_ repo: String) -> ServerInfo? {
        let file = (repo as NSString).appendingPathComponent(".redline/server.json")
        guard let data = FileManager.default.contents(atPath: file),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let pidNumber = dict["pid"] as? NSNumber,
              let url = dict["url"] as? String else { return nil }
        let pid = pidNumber.int32Value
        guard pid > 1, isAlive(pid) else { return nil }
        let port = (dict["port"] as? NSNumber)?.intValue ?? 0
        return ServerInfo(pid: pid, port: port, url: url)
    }

    static func isAlive(_ pid: Int32) -> Bool {
        kill(pid, 0) == 0 || errno == EPERM
    }
}

// MARK: - Launching the CLI

enum Launcher {
    struct LaunchError: Error {
        let message: String
    }

    static func logPath(for status: RepoStatus) -> String {
        let safe = status.name.replacingOccurrences(of: "/", with: "-")
        return (Paths.logsDir as NSString).appendingPathComponent("\(safe).log")
    }

    static func start(repo: RepoStatus, node: String, cli: String) throws -> pid_t {
        try FileManager.default.createDirectory(atPath: Paths.logsDir, withIntermediateDirectories: true)
        let log = logPath(for: repo)
        let header = "\n--- \(ISO8601DateFormatter().string(from: Date())) starting redline for \(repo.path)\n"
        if let handle = FileHandle(forWritingAtPath: log) ?? createLog(log) {
            handle.seekToEndOfFile()
            handle.write(Data(header.utf8))
            try? handle.close()
        }

        var env = ProcessInfo.processInfo.environment
        let nodeDir = (node as NSString).deletingLastPathComponent
        env["PATH"] = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
            .joined(separator: ":")
        return try spawnDetached(executable: node, arguments: [cli, repo.path], logPath: log, environment: env)
    }

    private static func createLog(_ path: String) -> FileHandle? {
        FileManager.default.createFile(atPath: path, contents: nil)
        return FileHandle(forWritingAtPath: path)
    }

    static func spawnDetached(
        executable: String,
        arguments: [String],
        logPath: String,
        environment: [String: String]
    ) throws -> pid_t {
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, logPath, O_WRONLY | O_CREAT | O_APPEND, 0o644)
        posix_spawn_file_actions_adddup2(&actions, 1, 2)

        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        var allSignals = sigset_t()
        var noSignals = sigset_t()
        sigfillset(&allSignals)
        sigemptyset(&noSignals)
        posix_spawnattr_setsigdefault(&attr, &allSignals)
        posix_spawnattr_setsigmask(&attr, &noSignals)
        let flags = POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
        posix_spawnattr_setflags(&attr, Int16(flags))

        let argv = ([executable] + arguments).map { strdup($0) } + [nil]
        let envp = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer {
            argv.forEach { free($0) }
            envp.forEach { free($0) }
        }

        var pid: pid_t = 0
        let result = posix_spawn(&pid, executable, &actions, &attr, argv, envp)
        guard result == 0 else {
            throw LaunchError(message: "Could not start \(executable): \(String(cString: strerror(result)))")
        }
        let child = pid
        DispatchQueue.global(qos: .utility).async {
            var status: Int32 = 0
            waitpid(child, &status, 0)
        }
        return child
    }
}

// MARK: - App

@MainActor
final class AppController: NSObject, NSApplicationDelegate, NSMenuDelegate {

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private var config = MenubarConfig.load()
    private var repos: [String] = []
    private var statuses: [RepoStatus] = []
    private var hasScanned = false
    private var scanning = false
    private var pendingRefresh = false
    private var pendingRediscover = false
    private var discoveredAt: Date?
    private var lastScanAt: Date?
    private var discoveredRoots: [String] = []

    private static let scanInterval: TimeInterval = 60
    private static let discoveryInterval: TimeInterval = 600

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let button = statusItem.button {
            let image = NSImage(systemSymbolName: "checklist", accessibilityDescription: "redline")
            image?.isTemplate = true
            button.image = image
            button.imagePosition = .imageLeading
        }
        menu.delegate = self
        menu.autoenablesItems = false
        statusItem.menu = menu
        rebuildMenu()
        refresh(rediscover: true)
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.scanInterval))
                guard let self else { return }
                self.refresh(rediscover: self.discoveryIsStale)
            }
        }
    }

    private var discoveryIsStale: Bool {
        guard let discoveredAt else { return true }
        return Date().timeIntervalSince(discoveredAt) > Self.discoveryInterval
            || discoveredRoots != config.expandedRoots
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        config = MenubarConfig.load()
        rebuildMenu()
        if let lastScanAt, Date().timeIntervalSince(lastScanAt) < 3 { return }
        refresh(rediscover: discoveryIsStale)
    }

    private func refresh(rediscover: Bool) {
        if scanning {
            pendingRefresh = true
            pendingRediscover = pendingRediscover || rediscover
            return
        }
        scanning = true
        let roots = config.expandedRoots
        let known: [String]? = rediscover || discoveredAt == nil ? nil : repos
        Task.detached(priority: .utility) { [weak self] in
            let found = known ?? Discovery.findRepos(roots: roots)
            let results = Scanner.scan(found)
            await self?.finishScan(repos: found, roots: roots, statuses: results, rediscovered: known == nil)
        }
    }

    private func finishScan(repos: [String], roots: [String], statuses: [RepoStatus], rediscovered: Bool) {
        self.repos = repos
        self.statuses = statuses
        if rediscovered {
            discoveredAt = Date()
            discoveredRoots = roots
        }
        lastScanAt = Date()
        hasScanned = true
        scanning = false
        rebuildMenu()
        if pendingRefresh {
            let rediscover = pendingRediscover
            pendingRefresh = false
            pendingRediscover = false
            refresh(rediscover: rediscover)
        }
    }

    private var visibleRepos: [RepoStatus] {
        statuses
            .filter(\.isInteresting)
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    private func rebuildMenu() {
        let visible = visibleRepos
        let changed = visible.filter { $0.changes > 0 }.count
        statusItem.button?.title = changed > 0 ? " \(changed)" : ""
        statusItem.button?.toolTip = changed > 0
            ? "redline: \(changed) \(changed == 1 ? "repo" : "repos") with uncommitted changes"
            : "redline"

        menu.removeAllItems()
        menu.addItem(disabled(headerText(changed: changed)))

        let problems = (config.problem.map { [$0] } ?? []) + config.toolProblems
        if !problems.isEmpty {
            problems.forEach { menu.addItem(disabled($0)) }
            menu.addItem(.separator())
        }

        if hasScanned {
            if repos.isEmpty {
                menu.addItem(disabled("No git repos found in \(config.rootsLabel)"))
                menu.addItem(disabled("Add folders to \"roots\" in settings, then click Refresh."))
            } else if visible.isEmpty {
                menu.addItem(disabled("No uncommitted changes in \(config.rootsLabel)"))
            } else {
                visible.forEach { menu.addItem(repoItem($0, canLaunch: config.toolProblems.isEmpty)) }
            }
        }

        menu.addItem(.separator())
        menu.addItem(action("Refresh", #selector(refreshClicked), key: "r"))
        menu.addItem(action("Edit settings…", #selector(editSettings), key: ","))
        menu.addItem(action("Open logs folder", #selector(openLogs)))
        menu.addItem(.separator())
        menu.addItem(action("Quit Redline", #selector(quit), key: "q"))
    }

    private func headerText(changed: Int) -> String {
        if !hasScanned { return "Scanning \(config.rootsLabel)…" }
        if changed == 0 { return "redline" }
        return "redline: \(changed) \(changed == 1 ? "repo" : "repos") with changes"
    }

    private func repoItem(_ repo: RepoStatus, canLaunch: Bool) -> NSMenuItem {
        let count: String
        switch repo.changes {
        case 0:
            count = "no changes"
        case 1:
            count = "1 file"
        default:
            count = "\(repo.changes) files"
        }
        let item = NSMenuItem(title: "\(repo.name) — \(count)", action: nil, keyEquivalent: "")
        item.state = repo.server == nil ? .off : .on
        item.toolTip = repo.server.map { "\(Paths.abbreviate(repo.path))\nReview server: \($0.url)" }
            ?? Paths.abbreviate(repo.path)

        let submenu = NSMenu()
        submenu.autoenablesItems = false
        let open = action("Open review", #selector(openReview(_:)), repo: repo.path)
        open.isEnabled = repo.server != nil || canLaunch
        submenu.addItem(open)
        if repo.server != nil {
            submenu.addItem(action("Stop review server", #selector(stopServer(_:)), repo: repo.path))
        }
        submenu.addItem(.separator())
        submenu.addItem(action("Reveal in Finder", #selector(reveal(_:)), repo: repo.path))
        submenu.addItem(action("Copy path", #selector(copyPath(_:)), repo: repo.path))
        item.submenu = submenu
        return item
    }

    private func disabled(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func action(_ title: String, _ selector: Selector, key: String = "", repo: String? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: selector, keyEquivalent: key)
        item.target = self
        item.representedObject = repo
        item.isEnabled = true
        return item
    }

    private func repoStatus(for sender: NSMenuItem) -> RepoStatus? {
        guard let path = sender.representedObject as? String else { return nil }
        return statuses.first { $0.path == path }
    }

    @objc private func openReview(_ sender: NSMenuItem) {
        guard let repo = repoStatus(for: sender) else { return }
        if let server = Scanner.readServer(repo.path), let url = URL(string: server.url) {
            NSWorkspace.shared.open(url)
            return
        }
        config = MenubarConfig.load()
        guard config.toolProblems.isEmpty, let node = config.nodePath, let cli = config.cliPath else {
            showError("Could not start redline", config.toolProblems.joined(separator: " "))
            return
        }
        do {
            _ = try Launcher.start(repo: repo, node: node, cli: cli)
            refreshSoon(after: 2)
        } catch let error as Launcher.LaunchError {
            showError("Could not start redline", error.message)
        } catch {
            showError("Could not start redline", error.localizedDescription)
        }
    }

    @objc private func stopServer(_ sender: NSMenuItem) {
        guard let repo = repoStatus(for: sender), let server = Scanner.readServer(repo.path) else {
            refresh(rediscover: false)
            return
        }
        kill(server.pid, SIGTERM)
        refreshSoon(after: 1)
    }

    @objc private func reveal(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    @objc private func copyPath(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(path, forType: .string)
    }

    @objc private func refreshClicked() {
        config = MenubarConfig.load()
        refresh(rediscover: true)
    }

    @objc private func editSettings() {
        _ = MenubarConfig.load()
        let url = URL(fileURLWithPath: Paths.configFile)
        if NSWorkspace.shared.urlForApplication(toOpen: url) != nil {
            NSWorkspace.shared.open(url)
        } else if let textEdit = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.TextEdit") {
            NSWorkspace.shared.open([url], withApplicationAt: textEdit, configuration: NSWorkspace.OpenConfiguration())
        }
    }

    @objc private func openLogs() {
        try? FileManager.default.createDirectory(atPath: Paths.logsDir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(URL(fileURLWithPath: Paths.logsDir))
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    private func refreshSoon(after seconds: Double) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            self?.refresh(rediscover: false)
        }
    }

    private func showError(_ title: String, _ message: String) {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.runModal()
    }

}

// MARK: - Entry point

enum Dump {
    static func run(roots: [String]) -> Int32 {
        var config = MenubarConfig.load()
        if !roots.isEmpty { config.roots = roots }
        print("config: \(Paths.abbreviate(Paths.configFile))")
        print("roots:  \(config.rootsLabel)")
        print("node:   \(config.nodePath ?? "(none)")")
        print("cli:    \(config.cliPath ?? "(none)")")
        config.problem.map { print("problem: \($0)") }
        config.toolProblems.forEach { print("problem: \($0)") }

        let discoverStart = Date()
        let repos = Discovery.findRepos(roots: config.expandedRoots)
        let discoverTime = Date().timeIntervalSince(discoverStart)
        let scanStart = Date()
        let statuses = Scanner.scan(repos)
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        let scanTime = Date().timeIntervalSince(scanStart)

        print("")
        let width = statuses.map(\.name.count).max() ?? 0
        for status in statuses {
            let name = status.name.padding(toLength: width, withPad: " ", startingAt: 0)
            var line = "\(status.isInteresting ? "*" : " ") \(name)  "
            if let error = status.error {
                line += "error: \(error.split(separator: "\n").first ?? "")"
            } else {
                line += String(format: "%4d changed", status.changes)
            }
            if let server = status.server { line += "  [server pid \(server.pid) \(server.url)]" }
            line += "  \(Paths.abbreviate(status.path))"
            print(line)
        }
        let changed = statuses.filter { $0.error == nil && $0.changes > 0 }.count
        let failed = statuses.filter { $0.error != nil }.count
        let running = statuses.filter { $0.server != nil }.count
        print("")
        print(String(
            format: "%d repos discovered in %.2fs; scanned in %.2fs; %d with changes, %d running servers, %d errors",
            statuses.count, discoverTime, scanTime, changed, running, failed
        ))
        return 0
    }
}

@main
@MainActor
enum RedlineMenuBar {
    static func main() {
        if CommandLine.arguments.contains("--dump") {
            exit(Dump.run(roots: CommandLine.arguments.dropFirst().filter { $0 != "--dump" }))
        }
        let app = NSApplication.shared
        let controller = AppController()
        app.delegate = controller
        app.setActivationPolicy(.accessory)
        withExtendedLifetime(controller) {
            app.run()
        }
    }
}
