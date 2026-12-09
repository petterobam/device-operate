import AppKit
import Darwin
import Foundation

// Clipboard history helper for 我的macOS.
//
// The helper owns the AppKit pasteboard boundary. It emits one JSON object per
// pasteboard change, and writes non-text representations into a caller-owned
// media directory so the Node service only has to persist metadata and paths.

struct HelperError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

func isoDate(_ date: Date = Date()) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
}

func emit(_ object: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object, options: []),
          let line = String(data: data, encoding: .utf8) else {
        return
    }
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func emitError(_ message: String) {
    emit(["type": "error", "message": message])
}

func fileName(for type: NSPasteboard.PasteboardType) -> String {
    let raw = type.rawValue
    if raw == NSPasteboard.PasteboardType.png.rawValue { return "image.png" }
    if raw == NSPasteboard.PasteboardType.tiff.rawValue { return "image.tiff" }
    if raw == "public.jpeg" { return "image.jpg" }
    if raw == "public.heic" { return "image.heic" }
    if raw == "com.compuserve.gif" { return "image.gif" }
    if raw == "public.html" { return "content.html" }
    if raw == "public.rtf" { return "content.rtf" }
    if raw == "com.adobe.pdf" { return "document.pdf" }
    if raw == "com.apple.webarchive" { return "page.webarchive" }
    return "blob.bin"
}

func typeStem(for type: NSPasteboard.PasteboardType) -> String {
    let safe = type.rawValue.replacingOccurrences(of: "[^A-Za-z0-9]", with: "_", options: .regularExpression)
    return safe.isEmpty ? "type" : String(safe.prefix(60))
}

func fileExtension(for type: NSPasteboard.PasteboardType) -> String {
    let raw = type.rawValue
    let known: [String: String] = [
        "public.png": "png",
        "public.tiff": "tiff",
        "public.jpeg": "jpg",
        "public.heic": "heic",
        "com.compuserve.gif": "gif",
        "public.html": "html",
        "public.rtf": "rtf",
        "com.adobe.pdf": "pdf",
        "com.apple.webarchive": "webarchive",
        "public.url": "url",
        "public.file-url": "url",
        "public.vcard": "vcf",
        "public.ics": "ics"
    ]
    if let ext = known[raw] { return ext }
    let normalized = raw.replacingOccurrences(of: "public.", with: "")
        .replacingOccurrences(of: "com.", with: "")
        .replacingOccurrences(of: "org.", with: "")
    let safe = normalized.replacingOccurrences(of: "[^A-Za-z0-9]", with: "_", options: .regularExpression)
    return safe.isEmpty ? "bin" : String(safe.prefix(42))
}

func mimeType(for type: NSPasteboard.PasteboardType) -> String {
    let raw = type.rawValue
    let known: [String: String] = [
        "public.png": "image/png",
        "public.tiff": "image/tiff",
        "public.jpeg": "image/jpeg",
        "public.heic": "image/heic",
        "com.compuserve.gif": "image/gif",
        "public.html": "text/html",
        "public.rtf": "application/rtf",
        "com.adobe.pdf": "application/pdf",
        "com.apple.webarchive": "application/x-webarchive",
        "public.url": "text/uri-list",
        "public.file-url": "text/uri-list",
        "public.vcard": "text/vcard",
        "public.ics": "text/calendar"
    ]
    return known[raw] ?? "application/octet-stream"
}

func isTextOnlyType(_ type: NSPasteboard.PasteboardType) -> Bool {
    let raw = type.rawValue
    return raw.contains("utf8")
        || raw.contains("utf16")
        || raw == "public.plain-text"
        || raw == "public.text"
        || raw == "NSStringPboardType"
}

func isImageType(_ type: NSPasteboard.PasteboardType) -> Bool {
    let raw = type.rawValue
    return raw == NSPasteboard.PasteboardType.png.rawValue
        || raw == NSPasteboard.PasteboardType.tiff.rawValue
        || raw == "public.jpeg"
        || raw == "public.heic"
        || raw == "com.compuserve.gif"
}

func stringValue(from data: Data, type: NSPasteboard.PasteboardType) -> String? {
    if let string = String(data: data, encoding: .utf8), !string.isEmpty {
        return string
    }
    if let string = String(data: data, encoding: .utf16), !string.isEmpty {
        return string
    }
    return nil
}

func savePNG(from data: Data, to url: URL) throws -> (width: Int, height: Int) {
    guard let image = NSImage(data: data) else {
        throw HelperError(message: "无法解码图片数据")
    }
    guard let tiff = image.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: tiff),
          let png = bitmap.representation(using: .png, properties: [:]) else {
        throw HelperError(message: "无法转换为 PNG")
    }
    try png.write(to: url, options: .atomic)
    return (bitmap.pixelsWide, bitmap.pixelsHigh)
}

func frontmostApp() -> [String: String] {
    guard let app = NSWorkspace.shared.frontmostApplication else { return [:] }
    return [
        "name": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "",
        "path": app.bundleURL?.path ?? ""
    ]
}

func fileInfo(_ url: URL) -> [String: Any] {
    var isDirectory: ObjCBool = false
    let exists = FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory)
    var size: Int64 = 0
    if exists,
       let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
       let number = attributes[.size] as? NSNumber {
        size = number.int64Value
    }
    return [
        "path": url.path,
        "name": url.lastPathComponent.isEmpty ? url.path : url.lastPathComponent,
        "exists": exists,
        "isDirectory": exists && isDirectory.boolValue,
        "size": size
    ]
}

func combineText(_ fragments: [String]) -> (text: String, truncated: Bool) {
    let unique = Array(Set(fragments.filter { !$0.isEmpty })).sorted { $0.count > $1.count }
    let joined = unique.joined(separator: "\n\n")
    let limit = 2_000_000
    if joined.count <= limit { return (joined, false) }
    return (String(joined.prefix(limit)), true)
}

func capturePasteboard(to outputDirectory: URL, initial: Bool) -> [String: Any] {
    let pasteboard = NSPasteboard.general
    let items = pasteboard.pasteboardItems ?? []
    let captureID = UUID().uuidString.lowercased()
    let createdAt = isoDate()
    let fileManager = FileManager.default
    try? fileManager.createDirectory(at: outputDirectory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])

    var textFragments: [String] = []
    var typeRows: [[String: Any]] = []
    var imageAssets: [[String: Any]] = []
    var supportAssets: [[String: Any]] = []
    var rawBytes = 0

    for (itemIndex, item) in items.enumerated() {
        var imageSavedForItem = false
        let seenTypes = NSMutableSet()
        for type in item.types {
            let key = type.rawValue
            if seenTypes.contains(key) { continue }
            seenTypes.add(key)
            let data = item.data(forType: type)
            let byteCount = data?.count ?? 0
            rawBytes += byteCount
            typeRows.append([
                "type": key,
                "size": byteCount,
                "itemIndex": itemIndex,
                "kind": isImageType(type) ? "image" : (isTextOnlyType(type) ? "text" : "data")
            ])

            if isTextOnlyType(type), let data, let text = stringValue(from: data, type: type) {
                textFragments.append(text)
            }

            guard let data, !data.isEmpty else { continue }

            if isImageType(type), !imageSavedForItem {
                let outputName = "\(captureID)-image-\(itemIndex).png"
                let outputURL = outputDirectory.appendingPathComponent(outputName)
                do {
                    let dimensions = try savePNG(from: data, to: outputURL)
                    if let attributes = try? fileManager.attributesOfItem(atPath: outputURL.path),
                       let size = attributes[.size] as? NSNumber {
                        imageAssets.append([
                            "fileName": outputName,
                            "kind": "image",
                            "sourceType": key,
                            "mimeType": "image/png",
                            "bytes": size.intValue,
                            "width": dimensions.width,
                            "height": dimensions.height
                        ])
                    }
                    imageSavedForItem = true
                } catch {
                    // Keep the raw representation below if PNG conversion fails.
                }
            }

            let shouldSaveRaw = !isImageType(type) && !isTextOnlyType(type) && data.count <= 64 * 1024 * 1024
            if shouldSaveRaw {
                let outputName = "\(captureID)-\(itemIndex)-\(typeStem(for: type)).\(fileExtension(for: type))"
                let outputURL = outputDirectory.appendingPathComponent(outputName)
                do {
                    try data.write(to: outputURL, options: .atomic)
                    supportAssets.append([
                        "fileName": outputName,
                        "kind": type.rawValue == "com.adobe.pdf" ? "document" : (type.rawValue == "public.html" ? "html" : (type.rawValue == "public.rtf" ? "rich-text" : "attachment")),
                        "sourceType": key,
                        "mimeType": mimeType(for: type),
                        "bytes": data.count
                    ])
                } catch {
                    // Metadata still records the type and byte count.
                }
            }
        }
    }

    let fileClasses: [AnyClass] = [NSURL.self]
    let fileOptions: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
    let fileURLs = (pasteboard.readObjects(forClasses: fileClasses, options: fileOptions) as? [URL]) ?? []
    var seenFiles = Set<String>()
    let files = fileURLs.compactMap { url -> [String: Any]? in
        guard url.isFileURL, seenFiles.insert(url.path).inserted else { return nil }
        return fileInfo(url)
    }

    let combined = combineText(textFragments)
    let types = typeRows.sorted { lhs, rhs in
        let left = lhs["type"] as? String ?? ""
        let right = rhs["type"] as? String ?? ""
        return left < right
    }

    return [
        "type": "capture",
        "initial": initial,
        "id": captureID,
        "capturedAt": createdAt,
        "changeCount": pasteboard.changeCount,
        "sourceApp": frontmostApp(),
        "text": combined.text,
        "textTruncated": combined.truncated,
        "types": types,
        "files": files,
        "assets": imageAssets,
        "supportAssets": supportAssets,
        "rawBytes": rawBytes
    ]
}

func monitor(outputDirectory: URL) throws -> Never {
    let pasteboard = NSPasteboard.general
    let parentPID = getppid()
    var lastChangeCount = Int.min
    var first = true

    func tick() {
        // Do not leave a clipboard helper behind when the app/server exits.
        if getppid() != parentPID || getppid() == 1 {
            exit(0)
        }
        guard pasteboard.changeCount != lastChangeCount else { return }
        lastChangeCount = pasteboard.changeCount
        let payload = capturePasteboard(to: outputDirectory, initial: first)
        first = false
        emit(payload)
    }

    tick()
    let timer = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: true) { _ in
        tick()
    }
    RunLoop.main.add(timer, forMode: .common)
    RunLoop.main.run()
    exit(0)
}

func copyTextFromStdin() throws {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let text = String(data: data, encoding: .utf8) else {
        throw HelperError(message: "无法读取 UTF-8 文本")
    }
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    guard pasteboard.setString(text, forType: .string) else {
        throw HelperError(message: "无法写入剪贴板")
    }
    emit(["ok": true])
}

func copyAsset(path: String, typeRaw: String) throws {
    let url = URL(fileURLWithPath: path)
    let data = try Data(contentsOf: url)
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    guard pasteboard.setData(data, forType: NSPasteboard.PasteboardType(typeRaw)) else {
        throw HelperError(message: "无法写入剪贴板媒体")
    }
    emit(["ok": true])
}

func copyFiles(paths: [String]) throws {
    let urls = paths.map { URL(fileURLWithPath: $0) as NSURL }
    guard !urls.isEmpty else { throw HelperError(message: "没有可复制的文件") }
    let pasteboard = NSPasteboard.general
    pasteboard.clearContents()
    guard pasteboard.writeObjects(urls) else {
        throw HelperError(message: "无法写入文件剪贴板")
    }
    emit(["ok": true])
}

do {
    let args = CommandLine.arguments
    guard args.count >= 2 else { throw HelperError(message: "缺少命令") }
    let command = args[1]
    switch command {
    case "monitor":
        guard args.count >= 3 else { throw HelperError(message: "缺少媒体目录") }
        try monitor(outputDirectory: URL(fileURLWithPath: args[2]))
    case "capture":
        guard args.count >= 3 else { throw HelperError(message: "缺少媒体目录") }
        emit(capturePasteboard(to: URL(fileURLWithPath: args[2]), initial: false))
    case "copy-text":
        try copyTextFromStdin()
    case "copy-asset":
        guard args.count >= 4 else { throw HelperError(message: "缺少媒体路径或类型") }
        try copyAsset(path: args[2], typeRaw: args[3])
    case "copy-files":
        try copyFiles(paths: Array(args.dropFirst(2)))
    default:
        throw HelperError(message: "不支持的命令：\(command)")
    }
} catch {
    emitError(error.localizedDescription)
    exit(1)
}
