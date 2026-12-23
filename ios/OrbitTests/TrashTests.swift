import XCTest
@testable import Orbit

@MainActor
final class TrashTests: XCTestCase {
    private func store(_ service: SampleFiles = SampleFiles()) async throws -> FilesStore {
        let store = FilesStore(service: service, authenticator: FakeAuthenticator(), vault: MemoryVault())
        try await store.load(nil)
        return store
    }

    func testDecodesTrash() throws {
        let trash = try OrbitAPI.decoder().decode(Trash.self, from: Data(#"""
        {"days":30,"items":[
          {"type":"folder","_id":"f1","name":"Výlety","size":2048,"files":3,"trashedAt":"2026-12-20T10:00:00.000Z","expiresAt":"2027-01-19T10:00:00.000Z"},
          {"type":"file","_id":"a1","name":"x.pdf","mimeType":"application/pdf","size":10,"files":1,"trashedAt":"2026-12-19T10:00:00.000Z","expiresAt":"2027-01-18T10:00:00.000Z"}]}
        """#.utf8))
        XCTAssertEqual(trash.days, 30)
        XCTAssertEqual(trash.items.map(\.type), [.folder, .file])
        XCTAssertNil(trash.items[0].mimeType)
        XCTAssertEqual(trash.items[0].daysLeft(now: ISO8601DateFormatter().date(from: "2026-12-22T09:00:00Z")!), 29)
        XCTAssertEqual(trash.items[0].daysLeft(now: .distantFuture), 0)
    }

    func testDeletedFolderComesBackWithItsContents() async throws {
        let store = try await store()
        let photos = store.listing(nil)!.folders.first { $0.name == "Photos" }!
        try await store.delete([.folder(photos)], from: nil)
        try await store.loadTrash()
        let item = try XCTUnwrap(store.trash?.items.first)
        XCTAssertEqual(store.trash?.items.count, 1, "what went along with the folder isn't listed")
        XCTAssertEqual(item.files, 4)
        try await store.restore(item)
        XCTAssertEqual(store.trash?.items.count, 0)
        XCTAssertTrue(store.listing(nil)!.folders.contains { $0.id == photos.id }, "shows without a refresh")
        try await store.load(photos.id)
        XCTAssertEqual(store.listing(photos.id)?.files.count, 2)
    }

    func testDeleteForeverAndEmpty() async throws {
        let store = try await store()
        try await store.delete(store.listing(nil)!.files.map(ItemRef.file), from: nil)
        try await store.loadTrash()
        let count = store.trash!.items.count
        XCTAssertGreaterThan(count, 2)
        try await store.deleteForever(store.trash!.items[0])
        XCTAssertEqual(store.trash?.items.count, count - 1)
        try await store.emptyTrash()
        XCTAssertEqual(store.trash?.items.count, 0)
        try await store.load(nil)
        XCTAssertEqual(store.listing(nil)?.files.count, 0)
    }

    // A folder's password covers the folders inside it

    private func nested(_ service: SampleFiles) async throws -> (outer: OrbitFolder, inner: OrbitFolder, deep: OrbitFolder) {
        let outer = try await service.browse(nil, password: nil).folders.first { $0.name == "Work" }!
        let inner = try await service.createFolder(name: "Clients", parentID: outer.id)
        return (outer, inner, try await service.createFolder(name: "2026", parentID: inner.id))
    }

    func testPasswordTypedOnceOpensFoldersInside() async throws {
        let service = SampleFiles()
        let (outer, inner, deep) = try await nested(service)
        let store = try await store(service)
        do {
            try await store.load(inner.id)
            XCTFail("opened without a password")
        } catch { XCTAssertEqual(error as? OrbitError, .folderLocked) }
        try await store.open(folderID: outer.id, password: "orbit")
        try await store.load(inner.id)
        try await store.load(deep.id)
        XCTAssertNotNil(store.listing(deep.id))
    }

    func testInnerFolderWithItsOwnPasswordStillAsks() async throws {
        let service = SampleFiles()
        let (outer, inner, _) = try await nested(service)
        _ = try await service.setFolderPassword(inner.id, "other")
        let store = try await store(service)
        try await store.open(folderID: outer.id, password: "orbit")
        do {
            try await store.load(inner.id)
            XCTFail("the outer password opened it")
        } catch { XCTAssertEqual(error as? OrbitError, .folderLocked) }
        try await store.open(folderID: inner.id, password: "other")
        try await store.load(outer.id)
        XCTAssertNotNil(store.listing(outer.id), "the outer password is still known")
    }

    func testInnerFolderStaysShutAfterFaceIDRelocks() async throws {
        let service = SampleFiles()
        let (outer, inner, _) = try await nested(service)
        let store = try await store(service)
        try await store.setFaceIDLock(.folder(outer), strict: true)
        _ = await store.passFaceID(for: .folder(outer))
        try await store.open(folderID: outer.id, password: "orbit")
        try await store.load(inner.id)
        store.relockFaceID()
        XCTAssertNil(store.listing(inner.id))
        do {
            try await store.load(inner.id)
            XCTFail("the saved password was used without Face ID")
        } catch { XCTAssertEqual(error as? OrbitError, .folderLocked) }
        _ = await store.passFaceID(for: .folder(outer))
        try await store.load(inner.id)
        XCTAssertNotNil(store.listing(inner.id))
    }
}
