import Foundation

/// Something deleted, waiting in the Trash (`GET /trash`).
struct TrashItem: Decodable, Identifiable, Hashable {
    enum Kind: String, Decodable { case file, folder }

    let id: String
    let type: Kind
    let name: String
    var mimeType: String?
    /// Everything inside, for a folder.
    var size: Int64
    var files: Int
    var trashedAt: Date
    var expiresAt: Date

    enum CodingKeys: String, CodingKey { case id = "_id", type, name, mimeType, size, files, trashedAt, expiresAt }

    /// Enough of the item for its Face ID lock.
    var ref: ItemRef {
        switch type {
        case .file: .file(OrbitFile(id: id, filename: name, mimeType: mimeType ?? "", size: size))
        case .folder: .folder(OrbitFolder(id: id, name: name))
        }
    }

    func daysLeft(now: Date = Date()) -> Int { max(0, Int((expiresAt.timeIntervalSince(now) / 86400).rounded(.up))) }
}

struct Trash: Decodable, Equatable {
    /// How long the server keeps deleted items.
    var days: Int
    var items: [TrashItem]
}
