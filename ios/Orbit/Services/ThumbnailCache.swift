import ImageIO
import UIKit

/// Downsampled image thumbnails, loaded through the service so they carry the sign-in.
/// Kept in memory and on disk: the server has no thumbnail endpoint, so a miss downloads the whole image.
@MainActor
final class ThumbnailCache {
    static let shared = ThumbnailCache()
    private let cache = NSCache<NSString, UIImage>()
    /// The largest thumbnail made per file, for a preview to show while the full image loads.
    private var latest: [String: String] = [:]
    nonisolated private let directory: URL

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "thumbnails")) {
        self.directory = directory
        cache.totalCostLimit = 64 * 1024 * 1024
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    func cached(_ key: String) -> UIImage? { cache.object(forKey: key as NSString) }

    /// Whatever thumbnail of this version of the file is already in memory.
    func placeholder(for file: OrbitFile) -> UIImage? {
        latest[Self.fileKey(file)].flatMap(cached)
    }

    func image(for file: OrbitFile, store: FilesStore, maxPixel: CGFloat) async -> UIImage? {
        let key = "\(Self.fileKey(file))-\(Int(maxPixel))"
        if let hit = cached(key) { return hit }
        // Only files from a folder this session opened touch the disk; a protected search hit always asks the server.
        let path: URL? = store.isOpenlyListed(file) ? directory.appending(path: key) : nil
        var image = await Task.detached(operation: { path.flatMap(Self.read) }).value
        if image == nil {
            // Left in the caller's task, so a tile scrolled away cancels its download.
            guard let data = try? await store.data(for: file), !Task.isCancelled else { return nil }
            image = await Task.detached(operation: { Self.make(data, maxPixel: maxPixel, saveTo: path) }).value
        }
        if let image {
            cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4))
            if maxPixel >= Self.size(of: latest[Self.fileKey(file)]) { latest[Self.fileKey(file)] = key }
        }
        return image
    }

    /// Sync now and sign-out: nothing of the old listings stays, in memory or on disk.
    func clear() {
        cache.removeAllObjects()
        latest = [:]
        try? FileManager.default.removeItem(at: directory)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    private static func fileKey(_ file: OrbitFile) -> String { "\(file.id)-\(Int(file.updatedAt.timeIntervalSince1970))" }
    private static func size(of key: String?) -> CGFloat { key.flatMap { $0.split(separator: "-").last }.flatMap { Double($0) }.map { CGFloat($0) } ?? 0 }

    nonisolated private static func read(_ path: URL) -> UIImage? {
        guard let data = try? Data(contentsOf: path), let image = UIImage(data: data) else { return nil }
        return image.preparingForDisplay() ?? image
    }

    nonisolated private static func make(_ data: Data, maxPixel: CGFloat, saveTo path: URL?) -> UIImage? {
        guard let image = downsample(data, maxPixel: maxPixel) else { return nil }
        guard let path else { return image }
        try? image.jpegData(compressionQuality: 0.8)?.write(to: path, options: [.atomic, .completeFileProtection])
        return image
    }

    nonisolated static func downsample(_ data: Data, maxPixel: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
}
