import AppKit
import CryptoKit
import Darwin

// MARK: - Paths and config

enum Paths {
    static let configFile = ("~/.config/redline/menubar.json" as NSString).expandingTildeInPath
    static let logsDir = ("~/Library/Logs/redline" as NSString).expandingTildeInPath
    static let hubLog = (logsDir as NSString).appendingPathComponent("hub.log")
    static let home: String = {
        if let custom = ProcessInfo.processInfo.environment["REDLINE_HOME"], !custom.isEmpty {
            return expand(custom)
        }
        return expand("~/.redline")
    }()
    static let hubFile = (home as NSString).appendingPathComponent("hub.json")
    static let reposDir = (home as NSString).appendingPathComponent("repos")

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

struct RepoStatus: Sendable {
    let path: String
    var name: String
    let changes: Int
    let storeKey: String
    let comments: Int
    let error: String?

    var isInteresting: Bool { comments > 0 || (error == nil && changes > 0) }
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
        let key = Store.key(for: repo)
        let comments = Store.openComments(key: key)
        switch gitStatus(repo) {
        case .success(let data):
            return RepoStatus(
                path: repo, name: name, changes: countChanges(data), storeKey: key, comments: comments, error: nil
            )
        case .failure(let message):
            return RepoStatus(path: repo, name: name, changes: 0, storeKey: key, comments: comments, error: message.text)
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
}

// MARK: - Comment store

enum Store {
    private static let keepChars = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-".utf16)

    static func realPath(_ path: String) -> String {
        guard let resolved = realpath(path, nil) else { return path }
        defer { free(resolved) }
        return String(cString: resolved)
    }

    static func key(for repo: String) -> String {
        let real = realPath(repo)
        let base = (real as NSString).lastPathComponent
        let safe = String(base.utf16.map { keepChars.contains($0) ? Character(UnicodeScalar(UInt8($0))) : "_" })
        let hex = Insecure.SHA1.hash(data: Data(real.utf8)).map { String(format: "%02x", $0) }.joined()
        return "\(safe)-\(hex.prefix(8))"
    }

    static func commentsFile(key: String) -> String {
        ((Paths.reposDir as NSString).appendingPathComponent(key) as NSString)
            .appendingPathComponent("comments.json")
    }

    static func openComments(key: String) -> Int {
        guard let data = FileManager.default.contents(atPath: commentsFile(key: key)),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let comments = dict["comments"] as? [[String: Any]] else { return 0 }
        return comments.filter { ($0["status"] as? String) != "resolved" }.count
    }
}

// MARK: - Hub

struct HubInfo: Sendable {
    let pid: Int
    let url: URL
    let docker: Bool
    let launchd: Bool
}

struct HubState: Sendable {
    let info: HubInfo?
    let alive: Bool

    var liveURL: URL? { alive ? info?.url : nil }

    var canStop: Bool {
        guard alive, let info else { return false }
        return !info.docker && !info.launchd
    }

    var statusText: String {
        guard alive, let info else { return "Hub not running" }
        let place = info.docker ? "in Docker at" : "at"
        return "Hub running \(place) \(info.url.absoluteString)"
    }

    func reviewURL(for repo: String) -> URL? {
        guard let base = liveURL,
              let encoded = repo.addingPercentEncoding(withAllowedCharacters: Hub.queryValueChars) else { return nil }
        return URL(string: "open?path=\(encoded)", relativeTo: base)?.absoluteURL
    }
}

final class Flag: @unchecked Sendable {

    private let lock = NSLock()
    private var value = false

    func set() {
        lock.lock()
        value = true
        lock.unlock()
    }

    func get() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

}

enum Hub {
    static let pingTimeout: TimeInterval = 1
    static let queryValueChars = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~/"
    )
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = pingTimeout
        configuration.timeoutIntervalForResource = pingTimeout
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.connectionProxyDictionary = [:]
        return URLSession(configuration: configuration)
    }()

    static func readInfo() -> HubInfo? {
        guard let data = FileManager.default.contents(atPath: Paths.hubFile),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              var text = dict["url"] as? String, !text.isEmpty else { return nil }
        if !text.hasSuffix("/") { text += "/" }
        guard let url = URL(string: text), url.scheme != nil, url.host != nil else { return nil }
        return HubInfo(
            pid: (dict["pid"] as? NSNumber)?.intValue ?? 0,
            url: url,
            docker: dict["docker"] as? Bool ?? false,
            launchd: dict["launchd"] as? Bool ?? false
        )
    }

    static func probe() -> HubState {
        guard let info = readInfo() else { return HubState(info: nil, alive: false) }
        return HubState(info: info, alive: ping(info.url))
    }

    static func current() async -> HubState {
        await Task.detached(priority: .userInitiated) { probe() }.value
    }

    static func waitUntilAlive(timeout: TimeInterval) async -> HubState {
        let deadline = Date().addingTimeInterval(timeout)
        while true {
            let state = await current()
            if state.alive || Date() >= deadline { return state }
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    static func ping(_ base: URL) -> Bool {
        guard let url = URL(string: "api/ping", relativeTo: base)?.absoluteURL else { return false }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: pingTimeout)
        let alive = Flag()
        let done = DispatchSemaphore(value: 0)
        let task = session.dataTask(with: request) { data, response, _ in
            defer { done.signal() }
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let data,
                  let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  dict["redline"] as? Bool == true else { return }
            alive.set()
        }
        task.resume()
        if done.wait(timeout: .now() + pingTimeout + 0.5) == .timedOut { task.cancel() }
        return alive.get()
    }
}

// MARK: - Launching the CLI

enum Launcher {
    struct LaunchError: Error {
        let message: String
    }

    static func run(
        _ arguments: [String],
        node: String,
        cli: String,
        onExit: (@Sendable (Int32) -> Void)? = nil
    ) throws {
        try FileManager.default.createDirectory(atPath: Paths.logsDir, withIntermediateDirectories: true)
        let log = Paths.hubLog
        let command = arguments.joined(separator: " ")
        let header = "\n--- \(ISO8601DateFormatter().string(from: Date())) redline \(command)\n"
        if let handle = FileHandle(forWritingAtPath: log) ?? createLog(log) {
            handle.seekToEndOfFile()
            handle.write(Data(header.utf8))
            try? handle.close()
        }

        var env = ProcessInfo.processInfo.environment
        let nodeDir = (node as NSString).deletingLastPathComponent
        env["PATH"] = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
            .joined(separator: ":")
        _ = try spawnDetached(
            executable: node, arguments: [cli] + arguments, logPath: log, environment: env, onExit: onExit
        )
    }

    static func lastLogLine() -> String? {
        guard let data = FileManager.default.contents(atPath: Paths.hubLog) else { return nil }
        return String(decoding: data.suffix(4096), as: UTF8.self)
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .last { !$0.isEmpty && !$0.hasPrefix("--- ") }
    }

    private static func createLog(_ path: String) -> FileHandle? {
        FileManager.default.createFile(atPath: path, contents: nil)
        return FileHandle(forWritingAtPath: path)
    }

    static func spawnDetached(
        executable: String,
        arguments: [String],
        logPath: String,
        environment: [String: String],
        onExit: (@Sendable (Int32) -> Void)? = nil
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
            onExit?(status & 0x7f == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f))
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
    private var hub: HubState?
    private var startingHub = false
    private var hasScanned = false
    private var scanning = false
    private var pendingRefresh = false
    private var pendingRediscover = false
    private var discoveredAt: Date?
    private var lastScanAt: Date?
    private var discoveredRoots: [String] = []

    private static let scanInterval: TimeInterval = 60
    private static let discoveryInterval: TimeInterval = 600
    private static let hubStartTimeout: TimeInterval = 5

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
            let hub = Hub.probe()
            let found = known ?? Discovery.findRepos(roots: roots)
            let results = Scanner.scan(found)
            await self?.finishScan(repos: found, roots: roots, statuses: results, hub: hub, rediscovered: known == nil)
        }
    }

    private func finishScan(repos: [String], roots: [String], statuses: [RepoStatus], hub: HubState, rediscovered: Bool) {
        self.repos = repos
        self.statuses = statuses
        self.hub = hub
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

    private func applyHub(_ state: HubState) {
        hub = state
        rebuildMenu()
    }

    private var visibleRepos: [RepoStatus] {
        statuses
            .filter(\.isInteresting)
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    private func rebuildMenu() {
        let visible = visibleRepos
        statusItem.button?.title = visible.isEmpty ? "" : " \(visible.count)"
        statusItem.button?.toolTip = visible.isEmpty
            ? "redline"
            : "redline: \(visible.count) \(visible.count == 1 ? "repo" : "repos") with changes or open comments"

        let canLaunch = config.toolProblems.isEmpty
        let hubAlive = hub?.alive == true

        menu.removeAllItems()
        menu.addItem(disabled(hubText))
        let openAll = action("Open all repositories", #selector(openAllRepositories), key: "o")
        openAll.isEnabled = !startingHub && (hubAlive || canLaunch)
        menu.addItem(openAll)
        if hub?.canStop == true, !startingHub {
            menu.addItem(action("Stop hub", #selector(stopHub)))
        }
        menu.addItem(.separator())

        let problems = (config.problem.map { [$0] } ?? []) + config.toolProblems
        if !problems.isEmpty {
            problems.forEach { menu.addItem(disabled($0)) }
            menu.addItem(.separator())
        }

        if !hasScanned {
            menu.addItem(disabled("Scanning \(config.rootsLabel)…"))
        } else if repos.isEmpty {
            menu.addItem(disabled("No git repos found in \(config.rootsLabel)"))
            menu.addItem(disabled("Add folders to \"roots\" in settings, then click Refresh."))
        } else if visible.isEmpty {
            menu.addItem(disabled("No uncommitted changes or open comments in \(config.rootsLabel)"))
        } else {
            visible.forEach { menu.addItem(repoItem($0, canOpen: hubAlive || canLaunch)) }
        }

        menu.addItem(.separator())
        menu.addItem(action("Refresh", #selector(refreshClicked), key: "r"))
        menu.addItem(action("Edit settings…", #selector(editSettings), key: ","))
        menu.addItem(action("Open logs folder", #selector(openLogs)))
        menu.addItem(.separator())
        menu.addItem(action("Quit Redline", #selector(quit), key: "q"))
    }

    private var hubText: String {
        if startingHub { return "Starting hub…" }
        return hub?.statusText ?? "Checking hub…"
    }

    private func repoItem(_ repo: RepoStatus, canOpen: Bool) -> NSMenuItem {
        var parts: [String] = []
        if repo.error != nil {
            parts.append("git status failed")
        } else {
            switch repo.changes {
            case 0:
                parts.append("no changes")
            case 1:
                parts.append("1 file")
            default:
                parts.append("\(repo.changes) files")
            }
        }
        if repo.comments > 0 {
            parts.append("\(repo.comments) \(repo.comments == 1 ? "comment" : "comments")")
        }
        let item = NSMenuItem(title: "\(repo.name) — \(parts.joined(separator: " · "))", action: nil, keyEquivalent: "")
        item.toolTip = Paths.abbreviate(repo.path) + (repo.error.map { "\n\($0)" } ?? "")

        let submenu = NSMenu()
        submenu.autoenablesItems = false
        let open = action("Open review", #selector(openReview(_:)), repo: repo.path)
        open.isEnabled = canOpen
        submenu.addItem(open)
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

    @objc private func openAllRepositories() {
        guard !startingHub else { return }
        Task { [weak self] in
            let current = await Hub.current()
            guard let self else { return }
            self.applyHub(current)
            if let url = current.liveURL {
                NSWorkspace.shared.open(url)
                return
            }
            guard self.runCLI(["start"], failure: "Could not start the hub") else { return }
            self.startingHub = true
            self.rebuildMenu()
            let started = await Hub.waitUntilAlive(timeout: Self.hubStartTimeout)
            self.startingHub = false
            self.applyHub(started)
            if let url = started.liveURL {
                NSWorkspace.shared.open(url)
            } else {
                self.showError(
                    "The hub did not start",
                    "Click Open logs folder and check hub.log, then try again."
                )
            }
        }
    }

    @objc private func stopHub() {
        guard runCLI(["stop"], failure: "Could not stop the hub", reportExit: true) else { return }
        refreshSoon(after: 1.5)
    }

    @objc private func openReview(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        Task { [weak self] in
            let current = await Hub.current()
            guard let self else { return }
            self.applyHub(current)
            if let url = current.reviewURL(for: path) {
                NSWorkspace.shared.open(url)
                return
            }
            guard self.runCLI(["open", path], failure: "Could not open the review", reportExit: true) else { return }
            self.refreshSoon(after: 3)
        }
    }

    @discardableResult
    private func runCLI(_ arguments: [String], failure: String, reportExit: Bool = false) -> Bool {
        config = MenubarConfig.load()
        guard config.toolProblems.isEmpty, let node = config.nodePath, let cli = config.cliPath else {
            showError(failure, config.toolProblems.joined(separator: " "))
            return false
        }
        var onExit: (@Sendable (Int32) -> Void)?
        if reportExit {
            onExit = { [weak self] code in
                guard code != 0 else { return }
                Task { @MainActor in self?.showExitError(failure, code: code) }
            }
        }
        do {
            try Launcher.run(arguments, node: node, cli: cli, onExit: onExit)
            return true
        } catch let error as Launcher.LaunchError {
            showError(failure, error.message)
        } catch {
            showError(failure, error.localizedDescription)
        }
        return false
    }

    private func showExitError(_ title: String, code: Int32) {
        let detail = Launcher.lastLogLine().map { "\n\n\($0)" } ?? ""
        showError(title, "redline exited with status \(code).\(detail)\n\nClick Open logs folder and check hub.log for details.")
        refresh(rediscover: false)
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
        let hub = Hub.probe()
        print("config: \(Paths.abbreviate(Paths.configFile))")
        print("roots:  \(config.rootsLabel)")
        print("node:   \(config.nodePath ?? "(none)")")
        print("cli:    \(config.cliPath ?? "(none)")")
        print("home:   \(Paths.abbreviate(Paths.home))")
        print("hub:    \(describe(hub))")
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
        let nameWidth = statuses.map(\.name.count).max() ?? 0
        let keyWidth = statuses.map(\.storeKey.count).max() ?? 0
        for status in statuses {
            let name = status.name.padding(toLength: nameWidth, withPad: " ", startingAt: 0)
            var line = "\(status.isInteresting ? "*" : " ") \(name)  "
            if let error = status.error {
                line += "error: \(error.split(separator: "\n").first ?? "")"
            } else {
                line += String(format: "%4d changed  %3d comments", status.changes, status.comments)
            }
            line += "  \(status.storeKey.padding(toLength: keyWidth, withPad: " ", startingAt: 0))"
            line += "  \(Paths.abbreviate(status.path))"
            print(line)
        }
        let changed = statuses.filter { $0.error == nil && $0.changes > 0 }.count
        let commented = statuses.filter { $0.comments > 0 }.count
        let failed = statuses.filter { $0.error != nil }.count
        print("")
        print(String(
            format: "%d repos discovered in %.2fs; scanned in %.2fs; %d with changes, %d with open comments, %d errors",
            statuses.count, discoverTime, scanTime, changed, commented, failed
        ))
        return 0
    }

    private static func describe(_ hub: HubState) -> String {
        guard let info = hub.info else { return "not running (no \(Paths.abbreviate(Paths.hubFile)))" }
        var flags = ["pid \(info.pid)"]
        if info.docker { flags.append("docker") }
        if info.launchd { flags.append("launchd") }
        let details = flags.joined(separator: ", ")
        if hub.alive { return "\(hub.statusText) (\(details))" }
        return "not running (stale \(Paths.abbreviate(Paths.hubFile)): \(info.url.absoluteString), \(details))"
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
