import UIKit

/// Full-screen photos at screen size, in memory and on disk, so a photo seen before opens at once.
@MainActor
final class PreviewImageCache {
    static let shared = PreviewImageCache()
    nonisolated static let maxPixel: CGFloat = 3000
    nonisolated private static let diskLimit = 400 * 1024 * 1024

    private let memory = NSCache<NSString, UIImage>()
    /// The page and its neighbour's prefetch share one download.
    private var running: [String: Task<UIImage?, Error>] = [:]
    nonisolated private let directory: URL

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "previews")) {
        self.directory = directory
        memory.totalCostLimit = 160 * 1024 * 1024
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    func cached(_ file: OrbitFile) -> UIImage? { memory.object(forKey: Self.key(file) as NSString) }

    /// nil when the bytes aren't an image iOS can decode.
    func image(for file: OrbitFile, store: FilesStore) async throws -> UIImage? {
        let key = Self.key(file)
        if let hit = memory.object(forKey: key as NSString) { return hit }
        if let task = running[key] { return try await task.value }
        let path = directory.appending(path: key)
        let task = Task { () throws -> UIImage? in
            if let image = await Task.detached(operation: { Self.read(path) }).value { return image }
            let data = try await store.data(for: file)
            return await Task.detached(operation: { Self.make(data, saveTo: path) }).value
        }
        running[key] = task
        defer { running[key] = nil }
        let image = try await task.value
        if let image { memory.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4)) }
        return image
    }

    func prefetch(_ file: OrbitFile, store: FilesStore) {
        guard cached(file) == nil else { return }
        Task { _ = try? await image(for: file, store: store) }
    }

    /// Sign-out: nothing of the account stays behind.
    func clear() {
        memory.removeAllObjects()
        try? FileManager.default.removeItem(at: directory)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    private static func key(_ file: OrbitFile) -> String { "\(file.id)-\(Int(file.updatedAt.timeIntervalSince1970))" }

    nonisolated private static func read(_ path: URL) -> UIImage? {
        guard let data = try? Data(contentsOf: path), let image = UIImage(data: data) else { return nil }
        // Recently used files survive the pruning.
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: path.path)
        return image.preparingForDisplay() ?? image
    }

    nonisolated private static func make(_ data: Data, saveTo path: URL) -> UIImage? {
        guard let image = ThumbnailCache.downsample(data, maxPixel: maxPixel) else { return nil }
        try? image.jpegData(compressionQuality: 0.9)?.write(to: path, options: [.atomic, .completeFileProtection])
        prune(path.deletingLastPathComponent())
        return image.preparingForDisplay() ?? image
    }

    /// Oldest first, until the folder fits the limit.
    nonisolated private static func prune(_ directory: URL) {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys) else { return }
        var files = urls.compactMap { url -> (URL, Int, Date)? in
            guard let v = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, v.fileSize ?? 0, v.contentModificationDate ?? .distantPast)
        }
        var total = files.reduce(0) { $0 + $1.1 }
        guard total > diskLimit else { return }
        files.sort { $0.2 < $1.2 }
        for (url, size, _) in files where total > diskLimit {
            try? FileManager.default.removeItem(at: url)
            total -= size
        }
    }
}

extension Data {
    /// Screen-sized and off the main thread, without keeping a copy.
    func decodedForPreview() async -> UIImage? {
        let data = self
        return await Task.detached { ThumbnailCache.downsample(data, maxPixel: PreviewImageCache.maxPixel) }.value
    }
}
