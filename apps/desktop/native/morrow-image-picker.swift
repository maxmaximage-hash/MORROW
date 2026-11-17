import AppKit
import Foundation

if CommandLine.arguments.contains("--probe") {
    print("ready")
    exit(0)
}

let requestedDirectory = CommandLine.arguments.dropFirst().first ?? ""
let fileManager = FileManager.default
let panel = NSOpenPanel()
panel.title = "选择朋友圈图片"
panel.prompt = "添加图片"
panel.message = "可多选，选择完成后由 MORROW 过滤图片格式"
panel.allowsMultipleSelection = true
panel.canChooseFiles = true
panel.canChooseDirectories = false
panel.canCreateDirectories = false
panel.resolvesAliases = true
panel.treatsFilePackagesAsDirectories = false

var isDirectory: ObjCBool = false
if !requestedDirectory.isEmpty,
   fileManager.fileExists(atPath: requestedDirectory, isDirectory: &isDirectory),
   isDirectory.boolValue {
    panel.directoryURL = URL(fileURLWithPath: requestedDirectory, isDirectory: true)
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
application.activate(ignoringOtherApps: true)

if panel.runModal() == .OK {
    let output = panel.urls.map(\.path).joined(separator: "\n")
    if let data = "\(output)\n".data(using: .utf8) {
        FileHandle.standardOutput.write(data)
    }
}
