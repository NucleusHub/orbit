import Foundation
import Observation

/// What the app has loaded from the server, and the passwords given this session (the web keeps them in sessionStorage).
@MainActor
@Observable
final class FilesStore {
    var service: FilesService
    private(set) var listings: [String: Listing] = [:]
    /// Search hits as the server sent them; `searchResults` hides what sits inside a locked folder.
    private var rawSearch: Listing?
    var searchResults: Listing? {
        guard var l = rawSearch else { return nil }
        l.folders.removeAll { isFaceIDLocked(folderID: $0.parentId) }
        l.files.removeAll { isFaceIDLocked(folderID: $0.folderId) }
        return l
    }
    private(set) var settings: OrbitSettings?
    private(set) var trash: Trash?
    private(set) var lastSynced: Date?
    private(set) var syncing = false
    var syncError: String?
    /// Raw URLs with unlock tokens, by file id.
    private(set) var unlockedURLs: [String: String] = [:]

    let authenticator: Authenticator
    /// Locks passed with Face ID (or their fallback) since the app last went to the background.
    private(set) var faceIDPassed: Set<String> = []
    /// Folder (or unlocked file) id -> parent id (nil at the root), from listings and the full tree, to find inherited locks.
    private var parents: [String: String?] = [:]
    /// Folders with a password of their own, from the same places.
    @ObservationIgnored private var withPassword: Set<String> = []
    @ObservationIgnored private var treeLoadedAt: Date?

    /// Given this session, by the id of the folder or file that has the password.
    @ObservationIgnored private var passwords: [String: String] = [:]
    /// Files whose plain URL the server refused (a search hit inside a protected folder).
    private var forbidden: Set<String> = []

    @ObservationIgnored private let vault: PasswordVault

    init(service: FilesService, authenticator: Authenticator = LocalAuthenticator(), vault: PasswordVault = KeychainVault()) {
        self.service = service
        self.authenticator = authenticator
        self.vault = vault
    }

    static func key(_ folderID: String?) -> String { folderID ?? "root" }

    func listing(_ folderID: String?) -> Listing? { listings[Self.key(folderID)] }

    // MARK: Loading

    /// Throws `.folderLocked` when the folder wants a password this session doesn't have.
    func load(_ folderID: String?) async throws {
        if folderID == nil, settings == nil {
            // The root never needs a saved password, so its listing and the locks can come in together.
            async let fetchedSettings = service.settings()
            async let root = service.browse(nil, password: nil)
            let (s, listing) = try await (fetchedSettings, root)
            if settings == nil { settings = s }
            learn(listing, in: nil)
            listings[Self.key(nil)] = listing
            return
        }
        try await requireLocks()
        await locate(folderID)
        let known = password(for: folderID)
        do {
            let listing = try await service.browse(folderID, password: known)
            learn(listing, in: folderID)
            listings[Self.key(folderID)] = listing
            // An outer folder's password opened it: kept for this one too if it has the same password, or a Face ID lock.
            if let known, let folderID, passwords[folderID] != known, withPassword.contains(folderID) || faceIDLock(for: folderID) != nil {
                remember(known, for: folderID)
            }
        } catch OrbitError.folderLocked {
            // The password changed elsewhere: what it protected mustn't stay on screen.
            listings[Self.key(folderID)] = nil
            if let folderID, forgetPassword(of: folderID) { return try await load(folderID) }
            throw OrbitError.folderLocked
        }
    }

    /// The folder a file lives in, fetched again (a search hit's conversion progress).
    func refreshFolder(of file: OrbitFile) async {
        await refresh(file.folderId)
        if let q = lastQuery, searchResults != nil { try? await search(q) }
    }

    /// Opens a protected folder; a wrong password is `.wrongPassword` and isn't remembered.
    func open(folderID: String, password: String) async throws {
        do {
            let listing = try await service.browse(folderID, password: password)
            learn(listing, in: folderID)
            keep(password, of: await passwordHolder(of: folderID) ?? folderID, for: folderID)
            listings[Self.key(folderID)] = listing
            passRelaxedLocks(folderID: folderID)
        } catch OrbitError.folderLocked {
            throw OrbitError.wrongPassword
        }
    }

    func refresh(_ folderID: String?) async {
        try? await load(folderID)
    }

    func search(_ query: String) async throws {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { clearSearch(); return }
        try await requireLocks()
        let hits = try await service.search(q)
        // Hits can sit deep inside a Face ID folder; without the tree they'd show before that's known.
        if settings?.faceIdLocks.isEmpty == false {
            if treeLoadedAt.map({ Date().timeIntervalSince($0) > 30 }) ?? true { try await loadTreeOrThrow() }
        }
        lastQuery = q
        rawSearch = hits
    }

    func clearSearch() {
        rawSearch = nil
        lastQuery = nil
    }

    /// "Sync now": everything on screen and the settings, fetched again.
    func syncNow() async {
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        ThumbnailCache.shared.clear()
        do {
            settings = try await service.settings()
            for key in listings.keys {
                let id = key == "root" ? nil : key
                if isFaceIDLocked(folderID: id) { listings[key] = nil; continue }
                do {
                    try await load(id)
                } catch OrbitError.folderLocked, OrbitError.notFound {
                    listings[key] = nil
                }
            }
            if listings["root"] == nil { try await load(nil) }
            settings = try await service.settings()
            await loadTree()
            syncError = nil
            lastSynced = Date()
        } catch {
            syncError = error.orbitMessage
        }
    }

    func needsPolling(_ folderID: String?) -> Bool {
        listing(folderID)?.files.contains { $0.transcodeStatus.isActive } ?? false
    }

    // MARK: Locked files

    func resolvedURL(for file: OrbitFile) -> String? {
        if let url = unlockedURLs[file.id] { return url }
        if forbidden.contains(file.id) { return nil }
        return file.url
    }

    func data(for file: OrbitFile) async throws -> Data { try await reading(file, service.data) }

    /// The server's PDF, JPEG or list of contents for a file that can't be shown as it is.
    func previewData(for file: OrbitFile) async throws -> Data {
        try await reading(file) { try await self.service.data(at: Self.previewPath($0)) }
    }

    nonisolated static func previewPath(_ rawPath: String) -> String {
        rawPath.replacingOccurrences(of: #"/raw(?=\?|$)"#, with: "/preview", options: .regularExpression)
    }

    /// Reads through a file's URL. A missing or refused one gets another try with a password already given.
    private func reading<T>(_ file: OrbitFile, _ read: (String) async throws -> T) async throws -> T {
        if let url = resolvedURL(for: file) {
            do { return try await read(url) } catch OrbitError.forbidden {
                forbidden.insert(file.id)
                unlockedURLs[file.id] = nil
            }
        }
        guard try await autoUnlock(.file(file)), let url = resolvedURL(for: file) else { throw OrbitError.forbidden }
        return try await read(url)
    }

    /// Reached through a folder this session opened and without a password of its own: fine to keep a copy on disk.
    func isOpenlyListed(_ file: OrbitFile) -> Bool {
        !file.protected && !forbidden.contains(file.id) && listing(file.folderId)?.files.contains { $0.id == file.id } == true
    }

    /// Whether a stream will open; a refused one goes through the unlock prompt.
    func probe(_ file: OrbitFile) async throws { try await reading(file, service.probe) }

    /// The file on disk under its own name, for the share sheet.
    func download(_ file: OrbitFile) async throws -> URL {
        let temp = try await reading(file, service.download)
        let dir = FileManager.default.temporaryDirectory.appending(path: "share/\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let out = dir.appending(path: file.filename)
        try FileManager.default.moveItem(at: temp, to: out)
        return out
    }

    func unlock(_ file: OrbitFile, password: String) async throws {
        unlockedURLs[file.id] = try await service.unlockFile(file.id, password: password)
        forbidden.remove(file.id)
        passRelaxedLocks(file: file)
        let id = located(.file(file))
        guard password != self.password(for: id) else { return }
        // A search hit without a password of its own asks for its folder's.
        var holder = id
        if let folderID = file.folderId, let above = await passwordHolder(of: folderID),
           (try? await service.verifyFolder(above, password: password)) != nil { holder = above }
        keep(password, of: holder, for: id)
    }

    /// The password gate before editing a protected item (`withAuth` on the web).
    func needsVerification(_ item: ItemRef) -> Bool {
        guard item.isProtected else { return false }
        switch item {
        case .file(let f): return unlockedURLs[f.id] == nil
        case .folder(let f): return ownPassword(f.id) == nil
        }
    }

    func verify(_ item: ItemRef, password: String) async throws {
        switch item {
        case .file(let f): try await unlock(f, password: password)
        case .folder(let f):
            try await service.verifyFolder(f.id, password: password)
            remember(password, for: f.id)
        }
    }

    /// Signing out: nothing from the account stays.
    func forget() {
        listings = [:]
        rawSearch = nil
        lastQuery = nil
        settings = nil
        trash = nil
        lastSynced = nil
        unlockedURLs = [:]
        forbidden = []
        passwords = [:]
        faceIDPassed = []
        parents = [:]
        withPassword = []
        treeLoadedAt = nil
        vault.removeAll()
        ThumbnailCache.shared.clear()
        PreviewImageCache.shared.clear()
    }

    // MARK: Face ID locks

    func faceIDLock(for itemID: String) -> FaceIDLock? { settings?.faceIdLocks[itemID] }

    /// Locks live in the settings; without them a locked folder would look open, so nothing shows until they're known.
    func requireLocks() async throws {
        if settings == nil { settings = try await service.settings() }
    }

    /// A folder reached without its parents (a deep link, a search hit) learns them before its lock is checked.
    func ensureKnown(_ folderID: String?) async throws {
        // The root can't be locked; its load fetches the locks alongside the listing.
        guard let folderID else { return }
        try await requireLocks()
        guard parents[folderID] == nil, settings?.faceIdLocks.isEmpty == false else { return }
        try await loadTreeOrThrow()
    }

    /// Every folder's parent, so a lock on an outer folder covers what's deep inside it.
    func loadTree() async { try? await loadTreeOrThrow() }

    private func loadTreeOrThrow() async throws {
        let all = try await service.allFolders()
        learn(all)
        for f in all { names[f.id] = f.name }
        treeLoadedAt = Date()
    }

    /// Folder names from the tree, for a deep-linked folder's title and Face ID prompt.
    private var names: [String: String] = [:]
    func folderName(_ id: String) -> String? { folder(id)?.name ?? names[id] }

    private func learn(_ listing: Listing, in folderID: String?) {
        learn(listing.folders)
        for (i, crumb) in listing.breadcrumbs.enumerated() { parents[crumb.id] = .some(i == 0 ? nil : listing.breadcrumbs[i - 1].id) }
    }

    private func learn(_ folders: [OrbitFolder]) {
        for f in folders {
            parents[f.id] = .some(f.parentId)
            if f.protected { withPassword.insert(f.id) } else { withPassword.remove(f.id) }
        }
    }

    /// This id and the known folders above it, innermost first.
    private func path(_ id: String?) -> [String] {
        var out: [String] = []
        var at = id
        while let id = at, !out.contains(id) {
            out.append(id)
            at = parents[id] ?? nil
        }
        return out
    }

    /// The locked ids above (and including) a folder, innermost first.
    private func lockChain(folderID: String?) -> [String] { path(folderID).filter { faceIDLock(for: $0) != nil } }

    private func lockChain(_ item: ItemRef) -> [String] {
        switch item {
        case .folder(let f): lockChain(folderID: f.id)
        case .file(let f): (faceIDLock(for: f.id) != nil ? [f.id] : []) + lockChain(folderID: f.folderId)
        }
    }

    private func pending(_ chain: [String]) -> [String] { chain.filter { !faceIDPassed.contains($0) } }

    /// Behind a Face ID lock, whether or not it's been passed.
    func hasFaceIDLock(folderID: String?) -> Bool { !lockChain(folderID: folderID).isEmpty }
    func hasFaceIDLock(_ item: ItemRef) -> Bool { !lockChain(item).isEmpty }
    func isFaceIDLocked(folderID: String?) -> Bool { !pending(lockChain(folderID: folderID)).isEmpty }
    func isFaceIDLocked(_ item: ItemRef) -> Bool { !pending(lockChain(item)).isEmpty }
    /// The item's own lock (not an inherited one), for its badge and menu.
    func ownFaceIDLock(_ item: ItemRef) -> FaceIDLock? { faceIDLock(for: item.rawID) }

    /// Asks for Face ID for every lock still in the way. `.usePassword` means: show the Orbit password prompt.
    func passFaceID(for item: ItemRef) async -> BiometricOutcome {
        let locks = pending(lockChain(item))
        guard !locks.isEmpty else { return .success }
        let strict = locks.contains { faceIDLock(for: $0)?.strict == true }
        // The item's password can only stand in for the item's own lock, never an outer folder's.
        let fallback = !strict && item.isProtected && locks == [item.rawID]
        let outcome = await authenticator.authenticate(reason: String(localized: "Open “\(item.name)”"), strict: strict,
                                                       passwordFallback: fallback)
        if outcome == .success { faceIDPassed.formUnion(locks) }
        return outcome
    }

    func passFaceID(folderID: String, name: String) async -> BiometricOutcome {
        await passFaceID(for: .folder(OrbitFolder(id: folderID, name: name)))
    }

    /// The Orbit password is the fallback for relaxed locks only.
    private func passRelaxedLocks(folderID: String) {
        if faceIDLock(for: folderID)?.strict == false, pending(lockChain(folderID: folderID)) == [folderID] { faceIDPassed.insert(folderID) }
    }

    private func passRelaxedLocks(file: OrbitFile) {
        if faceIDLock(for: file.id)?.strict == false, pending(lockChain(.file(file))) == [file.id] { faceIDPassed.insert(file.id) }
    }

    /// Back from the background: every lock asks again, and what was behind one leaves memory.
    func relockFaceID() {
        faceIDPassed = []
        for key in listings.keys where key != "root" && isFaceIDLocked(folderID: key) { listings[key] = nil }
        for id in unlockedURLs.keys where faceIDLock(for: id) != nil { unlockedURLs[id] = nil }
        // Passwords behind a lock come back from the vault only through Face ID.
        for (id, password) in passwords where !lockChain(folderID: id).isEmpty {
            vault.save(password, for: id)
            passwords[id] = nil
        }
    }

    // MARK: Passwords

    /// An item's own password: given this session, or saved here with Face ID standing in for typing it.
    private func ownPassword(_ id: String) -> String? {
        if passwords[id] == nil, canUseVault(folderID: id) { passwords[id] = vault.password(for: id) }
        return passwords[id]
    }

    /// The password for a folder: its own, or the nearest known one above it, since a folder's password covers what's inside.
    private func password(for folderID: String?) -> String? { path(folderID).lazy.compactMap { self.ownPassword($0) }.first }

    /// The folder whose password opens this one: itself, or the nearest above it that has one. Looked up fresh, as it may have changed elsewhere.
    private func passwordHolder(of folderID: String) async -> String? {
        await loadTree()
        return path(folderID).first(where: withPassword.contains)
    }

    /// For this session; behind a Face ID lock also on this device, so Face ID alone opens it from then on.
    private func remember(_ password: String, for id: String) {
        passwords[id] = password
        if !lockChain(folderID: id).isEmpty { vault.save(password, for: id) }
    }

    /// Remembers a password for the folder (or file) that has it, and for whatever Face ID guards on the way there from `id`.
    private func keep(_ password: String, of holder: String, for id: String) {
        remember(password, for: holder)
        for inside in path(id).prefix(while: { $0 != holder }) where faceIDLock(for: inside) != nil { remember(password, for: inside) }
    }

    /// Drops an outdated password; false when nothing was remembered for the item itself.
    private func forgetPassword(of id: String) -> Bool {
        guard passwords.removeValue(forKey: id) != nil else { return false }
        vault.remove(id)
        return true
    }

    /// An item's id, with a file's folder noted, so the locks around it are found by id alone.
    private func located(_ item: ItemRef) -> String {
        if case .file(let f) = item, parents[f.id] != .some(f.folderId) { parents[f.id] = .some(f.folderId) }
        return item.rawID
    }

    /// Finds out what a search hit or a linked folder is inside of, as a password given for that opens it too.
    private func locate(_ id: String?) async {
        if let outermost = path(id).last, parents[outermost] == nil, !passwords.isEmpty { await loadTree() }
    }

    /// Whether Face ID has been passed for everything covering this folder (so its saved password may be used).
    private func canUseVault(folderID: String) -> Bool {
        let chain = lockChain(folderID: folderID)
        return !chain.isEmpty && pending(chain).isEmpty
    }

    /// Opens a protected item with a password already given for it or a folder around it. False: it has to be asked for.
    func autoUnlock(_ item: ItemRef) async throws -> Bool {
        let id = located(item)
        await locate(id)
        guard !isFaceIDLocked(item), let known = password(for: id) else { return false }
        do {
            switch item {
            case .file(let f): try await unlock(f, password: known)
            case .folder(let f):
                try await service.verifyFolder(f.id, password: known)
                remember(known, for: f.id)
            }
            return true
        } catch OrbitError.wrongPassword {
            return forgetPassword(of: id) ? try await autoUnlock(item) : false
        }
    }

    /// Folders to seal in the Move tree: locked and not passed.
    var sealedFolders: Set<String> {
        Set((settings?.faceIdLocks.keys).map(Array.init) ?? []).subtracting(faceIDPassed)
    }

    func setFaceIDLock(_ item: ItemRef, strict: Bool?) async throws {
        let id = located(item)
        let known = password(for: id)
        settings = try await service.setFaceIDLock(id, strict: strict)
        if strict == nil {
            faceIDPassed.remove(id)
            vault.remove(id)
        }
        if let known { remember(known, for: id) }
    }

    // MARK: Trash

    func loadTrash() async throws {
        // A locked item keeps its lock in the Trash.
        try await requireLocks()
        trash = try await service.trash()
    }

    func restore(_ item: TrashItem) async throws {
        let folderID = try await service.restore(item)
        trash?.items.removeAll { $0.id == item.id }
        if listing(folderID) != nil { await refresh(folderID) }
    }

    func deleteForever(_ item: TrashItem) async throws {
        do { try await service.deleteForever(item) } catch {
            try? await loadTrash()
            throw error
        }
        trash?.items.removeAll { $0.id == item.id }
        await dropLocks([item])
    }

    func emptyTrash() async throws {
        let before = trash?.items ?? []
        do { try await service.emptyTrash() } catch {
            try? await loadTrash()
            throw error
        }
        try await loadTrash()
        let kept = Set(trash?.items.map(\.id) ?? [])
        await dropLocks(before.filter { !kept.contains($0.id) })
    }

    /// Something gone for good leaves its Face ID lock behind, which would only grow the map.
    private func dropLocks(_ items: [TrashItem]) async {
        for item in items where faceIDLock(for: item.id) != nil { try? await setFaceIDLock(item.ref, strict: nil) }
    }

    // MARK: Changes

    /// Runs a change, then reloads the folders it touched (and the search, if one is showing).
    private func change(_ affected: [String?], _ op: () async throws -> Void) async throws {
        do {
            try await op()
        } catch {
            // Part of a bulk change may have gone through; show what the server has now.
            await reload(affected)
            throw error
        }
        await reload(affected)
    }

    private func reload(_ affected: [String?]) async {
        for id in Set(affected.map(Self.key)) {
            await refresh(id == "root" ? nil : id)
        }
        if let q = lastQuery, searchResults != nil { try? await search(q) }
    }

    @ObservationIgnored var lastQuery: String?

    func createFolder(name: String, in parentID: String?) async throws -> OrbitFolder {
        var made: OrbitFolder?
        try await change([parentID]) { made = try await service.createFolder(name: name, parentID: parentID) }
        return made!
    }

    func rename(_ item: ItemRef, to name: String, in folderID: String?) async throws {
        try await change([folderID]) {
            switch item {
            case .file(let f): _ = try await service.renameFile(f.id, to: name)
            case .folder(let f): _ = try await service.renameFolder(f.id, to: name)
            }
        }
    }

    func move(_ items: [ItemRef], to target: String?, from folderID: String?) async throws {
        try await change([folderID, target]) {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for item in items {
                    group.addTask { [service] in
                        switch item {
                        case .file(let f): try await service.moveFile(f.id, to: target)
                        case .folder(let f): try await service.moveFolder(f.id, to: target)
                        }
                    }
                }
                var failure: Error?
                while let result = await group.nextResult() { if case .failure(let e) = result { failure = failure ?? e } }
                if let failure { throw failure }
            }
        }
        // Moved folders now live elsewhere; their cached listings would show stale breadcrumbs.
        for case .folder(let f) in items { listings[f.id] = nil }
    }

    func setPassword(_ items: [ItemRef], _ password: String?, in folderID: String?) async throws {
        try await change([folderID]) {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for item in items {
                    group.addTask { [service] in
                        switch item {
                        case .file(let f): _ = try await service.setFilePassword(f.id, password)
                        case .folder(let f): _ = try await service.setFolderPassword(f.id, password)
                        }
                    }
                }
                var failure: Error?
                while let result = await group.nextResult() { if case .failure(let e) = result { failure = failure ?? e } }
                if let failure { throw failure }
            }
        }
        for item in items {
            let id = located(item)
            unlockedURLs[id] = nil
            passwords[id] = nil
            vault.remove(id)
            if let password { remember(password, for: id) }
        }
    }

    func delete(_ items: [ItemRef], from folderID: String?) async throws {
        try await change([folderID]) {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for item in items {
                    group.addTask { [service] in
                        switch item {
                        case .file(let f): try await service.deleteFile(f.id)
                        case .folder(let f): try await service.deleteFolder(f.id)
                        }
                    }
                }
                var failure: Error?
                while let result = await group.nextResult() { if case .failure(let e) = result { failure = failure ?? e } }
                if let failure { throw failure }
            }
        }
        for item in items {
            unlockedURLs[item.rawID] = nil
            listings[item.rawID] = nil
        }
    }

    /// Creates a text file, or replaces `old` with one. The server can't rewrite bytes, so the new copy goes up before the old is deleted.
    @discardableResult
    func saveText(_ text: String, as filename: String, in folderID: String?, replacing old: OrbitFile? = nil) async throws -> OrbitFile {
        let url = FileManager.default.temporaryDirectory.appending(path: "text-\(UUID().uuidString).txt")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data(text.utf8).write(to: url)
        var saved: OrbitFile?
        try await change([folderID]) {
            saved = try await service.upload(url, filename: filename, mimeType: "text/plain", folderID: folderID, progress: { _, _ in })
            // Already deleted elsewhere: the new copy is the file now.
            if let old { do { try await service.deleteFile(old.id) } catch OrbitError.notFound {} }
        }
        if let old { unlockedURLs[old.id] = nil }
        return saved!
    }

    func transcode(_ file: OrbitFile, in folderID: String?) async throws {
        try await change([folderID]) { _ = try await service.transcode(file.id) }
    }

    func convertAll() async throws -> Int {
        let n = try await service.convertAll()
        for key in listings.keys { await refresh(key == "root" ? nil : key) }
        return n
    }

    func loadSettings() async {
        if let s = try? await service.settings() { settings = s }
    }

    func saveSettings(_ next: OrbitSettings) async throws {
        let previous = settings
        settings = next
        do {
            settings = try await service.saveSettings(next)
        } catch {
            settings = previous
            throw error
        }
    }

    /// A finished upload shows up in its folder.
    func uploaded(into folderID: String?) async {
        await refresh(folderID)
    }

    /// A folder as last listed anywhere, for its name and password state.
    func folder(_ id: String) -> OrbitFolder? {
        for l in listings.values { if let f = l.folders.first(where: { $0.id == id }) { return f } }
        return searchResults?.folders.first { $0.id == id }
    }

    /// The freshest copy of a file, for a preview that follows a conversion.
    func file(_ id: String) -> OrbitFile? {
        for l in listings.values { if let f = l.files.first(where: { $0.id == id }) { return f } }
        return searchResults?.files.first { $0.id == id }
    }
}
