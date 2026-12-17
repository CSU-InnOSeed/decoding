// 用 macOS 自带的 Vision「主体抠图」为每张卡生成前景实例蒙版（离线，不联网）
import Foundation
import Vision
import CoreImage
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: lift <in.png> <outPrefix>"); exit(1) }
let url = URL(fileURLWithPath: args[1])
guard let ci = CIImage(contentsOf: url) else { print("cannot read"); exit(1) }
let handler = VNImageRequestHandler(ciImage: ci, options: [:])
let req = VNGenerateForegroundInstanceMaskRequest()
do { try handler.perform([req]) } catch { print("vision error: \(error)"); exit(1) }
guard let obs = req.results?.first else { print("no subject"); exit(2) }
let ctx = CIContext()
let all = obs.allInstances
print("instances:", Array(all))
func writeMask(_ set: IndexSet, _ path: String) throws {
  let pb = try obs.generateScaledMaskForImage(forInstances: set, from: handler)
  let m = CIImage(cvPixelBuffer: pb)
  guard let cg = ctx.createCGImage(m, from: m.extent) else { return }
  let rep = NSBitmapImageRep(cgImage: cg)
  let gray = rep.converting(to: .genericGray, renderingIntent: .default) ?? rep
  try gray.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}
for i in all { try writeMask(IndexSet(integer: i), "\(args[2])-\(i).png") }
try writeMask(all, "\(args[2])-all.png")
