// Generate the macOS iconset without a network connection, image assets or a GUI session.
// Usage: swift desktop/mac/Icon.swift /path/to/KubeDeck.iconset
import CoreGraphics
import Foundation
import ImageIO

guard CommandLine.arguments.count == 2, CommandLine.arguments[1].hasSuffix(".iconset") else {
    fatalError("Expected a destination ending in .iconset")
}
let destination = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)

let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ hex: Int, _ alpha: CGFloat = 1) -> CGColor {
    let channels = [16, 8, 0].map { CGFloat((hex >> $0) & 255) / 255 }
    return CGColor(colorSpace: rgb, components: channels + [alpha])!
}

func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

func polygon(_ vertices: CGPoint...) -> CGPath {
    let p = CGMutablePath()
    p.addLines(between: vertices)
    p.closeSubpath()
    return p
}

// A continuous corner, reflected through successive quarter turns.
func tilePath() -> CGPath {
    let p = CGMutablePath()
    p.move(to: point(512, 92))
    for side in 0..<4 {
        let transform = CGAffineTransform(translationX: 512, y: 504)
            .rotated(by: .pi / 2 * CGFloat(side))
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { point(x, y).applying(transform) }
        p.addLine(to: at(139, -412))
        p.addCurve(to: at(350, -350), control1: at(277, -412), control2: at(312, -389))
        p.addCurve(to: at(412, -139), control1: at(389, -312), control2: at(412, -277))
        p.addLine(to: at(412, 0))
    }
    p.closeSubpath()
    return p
}

func render(_ pixels: Int) -> CGImage {
    let c = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                      bytesPerRow: 0, space: rgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(pixels) / 1024
    c.translateBy(x: 0, y: CGFloat(pixels))
    c.scaleBy(x: scale, y: -scale)

    func shade(_ path: CGPath, _ colors: [CGColor], _ from: CGPoint, _ to: CGPoint) {
        let gradient = CGGradient(colorsSpace: rgb, colors: colors as CFArray, locations: nil)!
        c.saveGState()
        c.addPath(path)
        c.clip()
        c.drawLinearGradient(gradient, start: from, end: to,
                             options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        c.restoreGState()
    }
    func stroke(_ path: CGPath, _ tint: CGColor, _ width: CGFloat) {
        c.addPath(path)
        c.setStrokeColor(tint)
        c.setLineJoin(.round)
        c.setLineWidth(width)
        c.strokePath()
    }
    func shadow(_ path: CGPath, offset: CGFloat, blur: CGFloat, strength: CGFloat) {
        c.saveGState()
        c.setShadow(offset: CGSize(width: 0, height: -offset * scale),
                    blur: blur * scale, color: color(0x010C19, strength))
        c.addPath(path)
        c.setFillColor(color(0x0B1C2B))
        c.fillPath()
        c.restoreGState()
    }

    let tile = tilePath()
    shadow(tile, offset: 15, blur: 27, strength: 0.32)
    shade(tile, [color(0x30455E), color(0x15283F), color(0x091628)], point(300, 80), point(686, 915))
    c.saveGState()
    c.addPath(tile)
    c.clip()
    let glow = CGGradient(colorsSpace: rgb,
        colors: [color(0x119E98, 0.30), color(0x0A938D, 0)] as CFArray, locations: nil)!
    c.drawRadialGradient(glow, startCenter: point(486, 490), startRadius: 0,
                        endCenter: point(486, 490), endRadius: 477, options: [])
    stroke(tile, color(0x020B14, 0.45), 14)
    stroke(tile, color(0xCAE9FF, 0.38), 5)
    c.restoreGState()

    // The same three stacked planes as public/logo.svg, with a light-facing left edge.
    let x: CGFloat = 512
    let left: CGFloat = 247
    let right: CGFloat = 777
    let rise: CGFloat = 136
    let bevel: CGFloat = pixels <= 32 ? 0 : 10
    func layer(_ y: CGFloat, _ height: CGFloat, _ bright: Int, _ middle: Int, _ far: Int) {
        let top = point(x, y + rise)
        let bottom = point(x, y + rise + height)
        let path = polygon(point(left, y), top, point(right, y), point(right, y + height),
                           bottom, point(left, y + height))
        shadow(path, offset: 19, blur: 25, strength: 0.62)
        shade(path, [color(bright), color(middle)], point(left, y), bottom)
        let face = polygon(top, point(right, y), point(right, y + height), bottom)
        shade(face, [color(far), color(middle)], bottom, point(right, y))
        if bevel > 0 {
            let rim = polygon(point(left, y), top, point(right, y), point(right, y + bevel),
                              point(x, y + rise + bevel), point(left, y + bevel))
            shade(rim, [color(0xFFFFFF, 0.55), color(0xB2FFFF, 0.12)], point(left, y), point(right, y))
            stroke(path, color(0xDAFFFE, 0.3), 2)
        }
    }
    layer(553, 99, 0xA0FFE5, 0x71EAD2, 0x2BB9B1)
    layer(390, 99, 0x49F4D4, 0x17C3B3, 0x09948F)

    let peak = point(x, 188)
    let edge = point(x, 464)
    let cap = polygon(peak, point(right, 326), edge, point(left, 326))
    shadow(cap, offset: 19, blur: 28, strength: 0.62)
    shade(cap, [color(0x86FFE1), color(0x25DDC0), color(0x0ACAAE)], point(400, 219), point(540, 464))
    let facet = polygon(peak, point(right, 326), edge)
    shade(facet, [color(0x3DE6C8), color(0x0AAEA2)], peak, point(694, 424))
    if bevel > 0 { stroke(cap, color(0xC1FFF4, 0.6), 2.5) }
    return c.makeImage()!
}

for size in [16, 32, 128, 256, 512] {
    for density in [1, 2] {
        let suffix = density == 2 ? "@2x" : ""
        let filename = "icon_\(size)x\(size)\(suffix).png"
        let url = destination.appendingPathComponent(filename)
        let writer = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(writer, render(size * density), nil)
        guard CGImageDestinationFinalize(writer) else { fatalError("Failed to write \(filename)") }
    }
}
