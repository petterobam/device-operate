import AppKit
import ApplicationServices
import CoreAudio
import Darwin
import Foundation

// Captures the frontmost macOS app and its focused window as small JSON lines.
// The Electron app owns storage, tagging and analysis; this helper only uses
// native APIs that are unavailable to the renderer.

private let browserBundleIDs: Set<String> = [
    "com.apple.Safari", "com.google.Chrome", "company.thebrowser.Browser", "org.mozilla.firefox",
    "com.microsoft.edgemac", "com.brave.Browser", "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
    "app.zen-browser.zen", "com.kagi.kagimacOS"
]

private struct Config: Decodable {
    var paused: Bool = false
    var idleMinutes: Double = 3
    var captureTitles: Bool = true
    var captureFiles: Bool = true
    var captureUrls: Bool = true
    var captureOpenApps: Bool = true
    var captureBackground: Bool = true
    var excludedApps: [String] = []

    static func load(path: String?) -> Config {
        guard let path, let data = FileManager.default.contents(atPath: path) else { return Config() }
        return (try? JSONDecoder().decode(Config.self, from: data)) ?? Config()
    }
}

private struct WindowInfo {
    var title = ""
    var path: String?
    var url: String?
}

private struct OpenApp: Codable {
    let bundleID: String
    let appName: String
}

private struct BackgroundApp: Codable {
    let bundleID: String
    let appName: String
    let layer: Int
}

private struct Sample: Codable {
    let bundleID: String
    let appName: String
    let category: String?
    let title: String
    let path: String?
    let url: String?
}

private struct CaptureLine: Codable {
    var type = "sample"
    let at: Double
    let trusted: Bool
    let idleSeconds: Double
    let paused: Bool
    let sample: Sample?
    let openApps: [OpenApp]
    let background: [BackgroundApp]
}

private enum AudioMonitor {
    private static var owners: [pid_t: (bundleID: String, name: String)?] = [:]

    private static func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, as type: T.Type) -> T? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                                                 mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<T>.size)
        let pointer = UnsafeMutablePointer<T>.allocate(capacity: 1)
        defer { pointer.deallocate() }
        guard AudioObjectGetPropertyData(object, &address, 0, nil, &size, pointer) == noErr else { return nil }
        return pointer.pointee
    }

    private static func processObjects() -> [AudioObjectID] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                                 mScope: kAudioObjectPropertyScopeGlobal,
                                                 mElement: kAudioObjectPropertyElementMain)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &address, 0, nil, &size, &objects) == noErr else { return [] }
        return objects
    }

    private static func owner(of pid: pid_t) -> (bundleID: String, name: String)? {
        if let cached = owners[pid] { return cached }
        var buffer = [CChar](repeating: 0, count: 4096)
        var found: (bundleID: String, name: String)?
        if proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 {
            let path = String(cString: buffer)
            let skipped = path.contains("/Input Methods/") || path.hasPrefix("/System/Library/")
                || path.hasPrefix("/usr/") || path.hasPrefix("/Library/Apple/")
            if !skipped, let range = path.range(of: ".app/") ?? path.range(of: ".app", options: [.anchored, .backwards]) {
                let bundlePath = String(path[..<range.lowerBound]) + ".app"
                if let bundle = Bundle(path: bundlePath), let id = bundle.bundleIdentifier {
                    let name = FileManager.default.displayName(atPath: bundlePath).replacingOccurrences(of: ".app", with: "")
                    found = (id, name)
                }
            }
        }
        if owners.count > 500 { owners.removeAll() }
        owners[pid] = found
        return found
    }

    static func current() -> [BackgroundApp] {
        var result: [BackgroundApp] = []
        var seen = Set<String>()
        for object in processObjects() {
            let output = value(object, kAudioProcessPropertyIsRunningOutput, as: UInt32.self) == 1
            let input = value(object, kAudioProcessPropertyIsRunningInput, as: UInt32.self) == 1
            guard output || input, let pid = value(object, kAudioProcessPropertyPID, as: pid_t.self),
                  let owner = owner(of: pid) else { continue }
            if input {
                let key = "mic:\(owner.bundleID)"
                if seen.insert(key).inserted { result.append(BackgroundApp(bundleID: owner.bundleID, appName: owner.name, layer: 2)) }
            }
            if output {
                let key = "audio:\(owner.bundleID)"
                if seen.insert(key).inserted { result.append(BackgroundApp(bundleID: owner.bundleID, appName: owner.name, layer: 1)) }
            }
        }
        return result
    }
}

private enum AXReader {
    private static let configureTimeout: Void = {
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.25)
    }()

    static var isTrusted: Bool { AXIsProcessTrusted() }

    static func requestTrust() {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
    }

    static func focusedWindow(pid: pid_t, isBrowser: Bool, previous: WindowInfo? = nil) -> WindowInfo {
        var info = WindowInfo()
        _ = configureTimeout
        let app = AXUIElementCreateApplication(pid)
        guard let window = element(app, kAXFocusedWindowAttribute) else { return info }
        info.title = string(window, kAXTitleAttribute) ?? ""

        if let document = string(window, kAXDocumentAttribute), let parsed = URL(string: document) {
            if parsed.isFileURL {
                info.path = parsed.path
            } else if parsed.scheme?.hasPrefix("http") == true {
                info.url = sanitize(parsed)
            }
        }
        if isBrowser, info.url == nil {
            if let previous, previous.url != nil, previous.title == info.title, !info.title.isEmpty {
                info.url = previous.url
            } else if let found = webAreaURL(in: window) {
                info.url = sanitize(found)
            }
        }
        return info
    }

    private static func sanitize(_ url: URL) -> String? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.query = nil
        parts.fragment = nil
        parts.user = nil
        parts.password = nil
        return parts.string
    }

    private static func webAreaURL(in window: AXUIElement) -> URL? {
        var queue = [window]
        var visited = 0
        let deadline = Date().addingTimeInterval(0.5)
        while !queue.isEmpty, visited < 350, Date() < deadline {
            let current = queue.removeFirst()
            visited += 1
            if string(current, kAXRoleAttribute) == "AXWebArea",
               let value = copy(current, "AXURL"), let url = value as? URL,
               url.scheme?.hasPrefix("http") == true {
                return url
            }
            if let children = copy(current, kAXChildrenAttribute) as? [AXUIElement] {
                queue.append(contentsOf: children)
            }
        }
        return nil
    }

    private static func copy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        var value: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        return status == .success ? value : nil
    }

    private static func string(_ element: AXUIElement, _ attribute: String) -> String? {
        copy(element, attribute) as? String
    }

    private static func element(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let value = copy(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }
}

private final class Capture {
    private let configPath: String?
    private let once: Bool
    private var lastWindow: (pid: pid_t, info: WindowInfo)?
    private var lastOpenSample = Date.distantPast
    private var openApps: [OpenApp] = []
    private var observer: NSObjectProtocol?

    init(configPath: String?, once: Bool) {
        self.configPath = configPath
        self.once = once
    }

    func run() {
        tick()
        if once { return }
        let timer = Timer(timeInterval: 2, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
        observer = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.tick() }
        RunLoop.main.run()
    }

    private func tick() {
        let config = Config.load(path: configPath)
        let now = Date()
        let trusted = AXReader.isTrusted
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
        var sample: Sample?

        if !config.paused,
           idle < max(30, config.idleMinutes * 60),
           let app = NSWorkspace.shared.frontmostApplication,
           let bundleID = app.bundleIdentifier,
           bundleID != "com.apple.loginwindow",
           bundleID != "com.apple.ScreenSaver.Engine",
           !config.excludedApps.contains(bundleID) {
            let pid = app.processIdentifier
            let previous = lastWindow?.pid == pid ? lastWindow?.info : nil
            let window = trusted
                ? AXReader.focusedWindow(pid: pid, isBrowser: browserBundleIDs.contains(bundleID), previous: previous)
                : WindowInfo()
            let category = app.bundleURL.flatMap { Bundle(url: $0) }?
                .object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String
            sample = Sample(
                bundleID: bundleID,
                appName: app.localizedName ?? bundleID,
                category: category,
                title: config.captureTitles ? window.title : "",
                path: config.captureFiles ? window.path : nil,
                url: config.captureUrls ? window.url : nil
            )
            lastWindow = (pid, window)
        }

        if config.captureOpenApps, now.timeIntervalSince(lastOpenSample) >= 10 {
            lastOpenSample = now
            var seen = Set<String>()
            var next: [OpenApp] = []
            for app in NSWorkspace.shared.runningApplications {
                let bundleID = app.bundleIdentifier ?? ""
                guard !app.isTerminated, app.activationPolicy == .regular, !bundleID.isEmpty,
                      !config.excludedApps.contains(bundleID), !seen.contains(bundleID) else { continue }
                seen.insert(bundleID)
                next.append(OpenApp(bundleID: bundleID, appName: app.localizedName ?? bundleID))
            }
            openApps = next
        } else if !config.captureOpenApps {
            openApps = []
        }

        let background = config.captureBackground && !config.paused
            ? AudioMonitor.current().filter { !config.excludedApps.contains($0.bundleID) }
            : []
        let line = CaptureLine(
            at: now.timeIntervalSince1970 * 1000,
            trusted: trusted,
            idleSeconds: idle,
            paused: config.paused,
            sample: sample,
            openApps: openApps,
            background: background
        )
        let encoder = JSONEncoder()
        if let data = try? encoder.encode(line), let text = String(data: data, encoding: .utf8) {
            print(text)
            fflush(stdout)
        }
    }
}

let arguments = CommandLine.arguments
if arguments.contains("--request-accessibility") {
    AXReader.requestTrust()
    exit(0)
}
let configIndex = arguments.firstIndex(of: "--config")
let configPath = configIndex.flatMap { index in
    index + 1 < arguments.count ? arguments[index + 1] : nil
}
let once = arguments.contains("--once")
private let capture = Capture(configPath: configPath, once: once)
capture.run()
