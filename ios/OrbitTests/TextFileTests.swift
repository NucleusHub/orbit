import XCTest
@testable import Orbit

@MainActor
final class TextFileTests: XCTestCase {
    func testOnlyPlainOwnedUnsharedTxtFilesAreEditable() {
        XCTAssertTrue(OrbitFile(id: "a", filename: "Notes.TXT", mimeType: "text/plain", size: 3).isEditableText)
        XCTAssertFalse(OrbitFile(id: "b", filename: "a.md", mimeType: "text/markdown", size: 3).isEditableText)
        XCTAssertFalse(OrbitFile(id: "c", filename: "a.txt", mimeType: "text/plain", size: 3, protected: true).isEditableText)
        XCTAssertFalse(OrbitFile(id: "d", filename: "a.txt", mimeType: "text/plain", size: 3, shared: true).isEditableText)
        XCTAssertFalse(OrbitFile(id: "e", filename: "a.txt", mimeType: "text/plain", size: 3, canEdit: false).isEditableText)
    }

    func testSaveTextCreatesThenReplacesFile() async throws {
        let store = FilesStore(service: SampleFiles(seeded: false))
        try await store.load(nil)

        try await store.saveText("Hello", as: "Notes.txt", in: nil)
        let first = store.listing(nil)!.files.first { $0.filename == "Notes.txt" }!
        XCTAssertEqual(first.mimeType, "text/plain")
        let firstBytes = try await store.data(for: first)
        XCTAssertEqual(firstBytes, Data("Hello".utf8))

        let replacement = try await store.saveText("Hello again", as: "Notes.txt", in: nil, replacing: first)
        let saved = store.listing(nil)!.files.filter { $0.filename == "Notes.txt" }
        XCTAssertEqual(saved.count, 1)
        XCTAssertEqual(replacement.id, saved[0].id)
        XCTAssertNotEqual(saved[0].id, first.id)
        let savedBytes = try await store.data(for: saved[0])
        XCTAssertEqual(savedBytes, Data("Hello again".utf8))
    }

    func testReplacingAFileDeletedElsewhereStillSaves() async throws {
        let service = SampleFiles(seeded: false)
        let store = FilesStore(service: service)
        try await store.load(nil)
        let first = try await store.saveText("Hello", as: "Notes.txt", in: nil)
        try await service.deleteFile(first.id)

        try await store.saveText("Hello again", as: "Notes.txt", in: nil, replacing: first)
        XCTAssertEqual(store.listing(nil)?.files.map(\.filename), ["Notes.txt"])
    }
}
