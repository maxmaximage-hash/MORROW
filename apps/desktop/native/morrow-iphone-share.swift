import AppKit
import AVFoundation
import Foundation
import ImageIO
import Photos
import UniformTypeIdentifiers

// The caller supplies the exact, ordered list for one local publishing batch.
// Validation never starts NSApplication, opens AirDrop or accesses the Photos library.
let validateOnly = CommandLine.arguments.dropFirst().first == "--validate"
let paths = Array(CommandLine.arguments.dropFirst(validateOnly ? 2 : 1))
let fileManager = FileManager.default
let dataRoot = fileManager.homeDirectoryForCurrentUser.appendingPathComponent("引力环球/软件开发中台/MORROW/data", isDirectory: true)
let folder = "iPhone 发布文件夹"

func fail(_ code: Int32, _ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}

func finish(_ status: String) -> Never {
    let liveCount = paths.filter { $0.lowercased().hasSuffix(".pvt") }.count
    print(#"{"ok":true,"status":"\#(status)","count":\#(paths.count),"liveCount":\#(liveCount)}"#)
    exit(0)
}

func isRegularFile(_ url: URL) -> Bool {
    guard let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]) else { return false }
    return info.isRegularFile == true && info.isSymbolicLink == false && (info.fileSize ?? 0) > 0
}

func hasStillTime(_ asset: AVAsset) -> Bool {
    asset.tracks(withMediaType: .metadata).contains { track in
        guard let reader = try? AVAssetReader(asset: asset) else { return false }
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        guard reader.canAdd(output) else { return false }
        reader.add(output)
        let adaptor = AVAssetReaderOutputMetadataAdaptor(assetReaderTrackOutput: output)
        guard reader.startReading() else { return false }
        defer { reader.cancelReading() }
        while let group = adaptor.nextTimedMetadataGroup() {
            if group.items.contains(where: { $0.identifier?.rawValue == "mdta/com.apple.quicktime.still-image-time" }) { return true }
        }
        return false
    }
}

func validateLivePhoto(_ url: URL, _ index: Int) {
    let prefix = "第 \(index) 张实况照片"
    guard let info = try? url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey, .contentTypeKey]),
          info.isDirectory == true, info.isPackage == true, info.contentType?.conforms(to: .livePhoto) == true,
          let files = try? fileManager.contentsOfDirectory(at: url, includingPropertiesForKeys: nil),
          files.count == 3, files.allSatisfy(isRegularFile) else {
        fail(3, prefix + "的系统包无效，请重新归集")
    }
    let stem = url.deletingPathExtension().lastPathComponent
    guard let image = files.first(where: { ["\(stem).JPG", "\(stem).HEIC"].contains($0.lastPathComponent) }),
          let video = files.first(where: { $0.lastPathComponent == "\(stem).MOV" }),
          let plist = files.first(where: { $0.lastPathComponent == "metadata.plist" }),
          let data = try? Data(contentsOf: plist),
          let meta = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
          meta["PFVideoComplementMetadataVersionKey"] as? String == "1" else {
        fail(3, prefix + "的图片、视频或描述文件不完整，请重新归集")
    }
    let asset = AVURLAsset(url: video)
    let contentID = asset.metadata(forFormat: .quickTimeMetadata).first { $0.identifier == .quickTimeMetadataContentIdentifier }?.stringValue
    guard let source = CGImageSourceCreateWithURL(image as CFURL, nil),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
          let maker = properties[kCGImagePropertyMakerAppleDictionary as String] as? [String: Any],
          let id = maker["17"] as? String, !id.isEmpty, id == contentID else {
        fail(3, prefix + "缺少匹配的苹果配对标识，请使用原始实况照片")
    }
    guard !asset.tracks(withMediaType: .video).isEmpty, hasStillTime(asset) else {
        fail(3, prefix + "缺少视频轨或实况关键帧时间，请使用原始实况照片")
    }

    // Photos can deliver an initial degraded still. Only a final Live Photo counts.
    var valid: Bool?
    let request = PHLivePhoto.request(withResourceFileURLs: [image, video], placeholderImage: nil,
                                      targetSize: CGSize(width: 384, height: 384), contentMode: .aspectFit) { photo, info in
        if info[PHLivePhotoInfoIsDegradedKey] as? Bool == true { return }
        valid = photo != nil && info[PHLivePhotoInfoErrorKey] == nil
    }
    let deadline = Date().addingTimeInterval(10)
    while valid == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
    if valid == nil { PHLivePhoto.cancelRequest(withRequestID: request) }
    guard valid == true else { fail(3, prefix + "未通过苹果实况照片校验，请检查原包") }
}

func validatedItems() -> [URL] {
    guard (1...9).contains(paths.count), Set(paths).count == paths.count else { fail(2, "请选择 1 至 9 个不同的发布文件") }
    let directory = URL(fileURLWithPath: paths[0]).deletingLastPathComponent()
    let inOutput = directory.path == dataRoot.appendingPathComponent(folder).path
    let inStaging = directory.deletingLastPathComponent().path == dataRoot.path && directory.lastPathComponent.hasPrefix(".\(folder).next-")
    let inQA = directory.path.hasPrefix(dataRoot.appendingPathComponent("qa").path + "/")
    guard inOutput || (validateOnly && (inStaging || inQA)) else { fail(2, "投送目录无效，请重新归集 iPhone 发布文件") }
    var urls: [URL] = []
    for (offset, path) in paths.enumerated() {
        let url = URL(fileURLWithPath: path)
        guard url.deletingLastPathComponent() == directory, !url.lastPathComponent.hasPrefix("."),
              path == url.standardizedFileURL.path, path == url.resolvingSymlinksInPath().path else {
            fail(2, "第 \(offset + 1) 项路径无效，请重新归集 iPhone 发布文件")
        }
        switch url.pathExtension.lowercased() {
        case "pvt":
            autoreleasepool { validateLivePhoto(url, offset + 1) }
        case "jpg", "jpeg", "png", "heic", "heif", "mp4", "mov":
            guard isRegularFile(url) else { fail(2, "第 \(offset + 1) 项文件缺失或不可读，请重新归集") }
        default:
            fail(2, "第 \(offset + 1) 项格式不受支持，请重新归集 iPhone 发布文件")
        }
        urls.append(url)
    }
    return urls
}

final class AirDropDelegate: NSObject, NSSharingServiceDelegate {
    func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
        finish("shared")
    }

    func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: Error) {
        let e = error as NSError
        if (e.domain == NSCocoaErrorDomain && e.code == NSUserCancelledError) ||
            (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) {
            finish("cancelled")
        }
        fail(5, "隔空投送未完成，请检查接收设备的隔空投送设置后重试")
    }
}

let items = validatedItems()
if validateOnly { finish("validated") }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AirDropDelegate()
guard let service = NSSharingService(named: .sendViaAirDrop), service.canPerform(withItems: items) else {
    fail(4, "当前无法使用隔空投送，请检查 Wi-Fi、蓝牙和系统共享设置")
}
service.delegate = delegate
DispatchQueue.main.async {
    app.activate(ignoringOtherApps: true)
    service.perform(withItems: items)
}
DispatchQueue.main.asyncAfter(deadline: .now() + 600) {
    fail(6, "等待隔空投送结果超时，请检查接收设备")
}
withExtendedLifetime((service, delegate)) { app.run() }
