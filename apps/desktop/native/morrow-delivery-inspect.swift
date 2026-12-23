import AVFoundation
import Foundation
import ImageIO

// Read only the metadata needed to pair an original still and its MOV.
// Never decode the video, open the Photos library or rewrite the source.
struct SourceInfo: Encodable {
    let valid: Bool
    var identifier: String?
}

func inspect(_ file: String) -> SourceInfo {
    let url = URL(fileURLWithPath: file)
    guard let info = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
          info.isRegularFile == true, info.isSymbolicLink != true else { return SourceInfo(valid: false) }
    if ["mov", "mp4", "m4v"].contains(url.pathExtension.lowercased()) {
        let asset = AVURLAsset(url: url)
        let identifier = asset.metadata(forFormat: .quickTimeMetadata)
            .first { $0.identifier == .quickTimeMetadataContentIdentifier }?.stringValue
        return SourceInfo(valid: !asset.tracks(withMediaType: .video).isEmpty, identifier: identifier)
    }
    guard let image = CGImageSourceCreateWithURL(url as CFURL, nil),
          CGImageSourceGetStatus(image) == .statusComplete,
          let properties = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [String: Any],
          (properties[kCGImagePropertyPixelHeight as String] as? Int ?? 0) > 0,
          (properties[kCGImagePropertyPixelWidth as String] as? Int ?? 0) > 0
    else { return SourceInfo(valid: false) }
    let maker = properties[kCGImagePropertyMakerAppleDictionary as String] as? [String: Any]
    return SourceInfo(valid: true, identifier: maker?["17"] as? String)
}

let paths = CommandLine.arguments.dropFirst()
guard (1...64).contains(paths.count) else { exit(2) }
let result = paths.map { file in autoreleasepool { inspect(file) } }
FileHandle.standardOutput.write(try JSONEncoder().encode(result))
