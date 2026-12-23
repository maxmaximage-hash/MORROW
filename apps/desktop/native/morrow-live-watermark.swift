import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

// The host supplies a photo or Live still and the same PNG placements used by the
// workbench preview. The movie is never decoded or rewritten by this helper.
struct Layer: Decodable {
    struct Asset: Decodable { let dataUrl: String }
    struct Placement: Decodable { let asset, left, top: Int }
    let width, height: Int
    let assets: [Asset]
    let placements: [Placement]
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func pairingID(_ properties: [String: Any]) -> String? {
    (properties[kCGImagePropertyMakerAppleDictionary as String] as? [String: Any])?["17"] as? String
}

let args = CommandLine.arguments
guard args.count == 2 || args.count == 4,
      let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
      let type = CGImageSourceGetType(source),
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
      let w = props[kCGImagePropertyPixelWidth as String] as? Int,
      let h = props[kCGImagePropertyPixelHeight as String] as? Int,
      w > 0, h > 0, w <= 80_000_000 / h else { fail("图片无法读取或像素尺寸过大") }
guard [UTType.jpeg, .heic, .heif, .png, .tiff, .bmp].contains(where: { $0.identifier == type as String }) else {
    fail("无法保留此图片的原格式并添加水印，已停止归集")
}
let orientation = props[kCGImagePropertyOrientation as String] as? Int32 ?? 1
let width = orientation >= 5 ? h : w
let height = orientation >= 5 ? w : h
if args.count == 2 {
    print(#"{"width":\#(width),"height":\#(height)}"#)
    exit(0)
}
guard let data = try? Data(contentsOf: URL(fileURLWithPath: args[2])),
      let layer = try? JSONDecoder().decode(Layer.self, from: data),
      layer.width == width, layer.height == height, !layer.placements.isEmpty,
      let photo = CGImageSourceCreateImageAtIndex(source, 0, nil),
      photo.width == w, photo.height == h else { fail("图片与水印尺寸不一致") }
let rgb = photo.colorSpace?.model == .rgb ? photo.colorSpace : CGColorSpace(name: CGColorSpace.sRGB)
guard let colorSpace = rgb,
      let canvas = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                             space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
    fail("无法创建原尺寸的图片")
}
canvas.draw(photo, in: CGRect(x: 0, y: 0, width: w, height: h))
// Keep the original storage orientation, mapping the on-screen layer back to
// the sensor coordinates. This also covers rotated and mirrored phone photos.
canvas.concatenate(CIImage(cgImage: photo).orientationTransform(forExifOrientation: orientation).inverted())
let prefix = "data:image/png;base64,"
let marks: [CGImage] = layer.assets.map { asset in
    guard asset.dataUrl.hasPrefix(prefix),
          let png = Data(base64Encoded: String(asset.dataUrl.dropFirst(prefix.count))),
          let image = CGImageSourceCreateWithData(png as CFData, nil),
          let mark = CGImageSourceCreateImageAtIndex(image, 0, nil) else { fail("水印素材解码失败") }
    return mark
}
for spot in layer.placements {
    guard marks.indices.contains(spot.asset) else { fail("水印素材不完整") }
    let mark = marks[spot.asset]
    canvas.draw(mark, in: CGRect(x: spot.left, y: height - spot.top - mark.height, width: mark.width, height: mark.height))
}

let url = URL(fileURLWithPath: args[3])
guard !FileManager.default.fileExists(atPath: url.path),
      let rendered = canvas.makeImage(),
      let dest = CGImageDestinationCreateWithURL(url as CFURL, type, 1, nil) else { fail("无法写入水印图片") }
var options = props
options[kCGImageDestinationLossyCompressionQuality as String] = 1.0
options[kCGImageDestinationEmbedThumbnail as String] = true
CGImageDestinationAddImage(dest, rendered, options as CFDictionary)
guard CGImageDestinationFinalize(dest),
      let output = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetType(output) == type,
      let saved = CGImageSourceCopyPropertiesAtIndex(output, 0, nil) as? [String: Any],
      saved[kCGImagePropertyPixelWidth as String] as? Int == w, saved[kCGImagePropertyPixelHeight as String] as? Int == h,
      (saved[kCGImagePropertyOrientation as String] as? Int32 ?? 1) == orientation,
      pairingID(saved) == pairingID(props) else { fail("图片的格式、尺寸、方向或实况配对标识校验失败") }
