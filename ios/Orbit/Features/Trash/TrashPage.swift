import NucleusUI
import SwiftUI

/// Deleted items, kept for a while: put them back or delete them for good (the web's TrashModal).
struct TrashPage: View {
    @Environment(FilesStore.self) private var files
    @Environment(Navigator.self) private var navigator
    @State private var problem: String?
    @State private var busy: Set<String> = []
    @State private var emptying = false

    private var actions: ItemActions { ItemActions(files: files, navigator: navigator, folderID: nil) }

    var body: some View {
        NucleusPage("Trash") {
            if let trash = files.trash {
                if trash.items.isEmpty {
                    NucleusEmptyState("trash", title: "The Trash is empty", message: "Deleted items stay here for \(trash.days) days.")
                        .padding(.top, 40)
                } else {
                    NucleusSection(footer: Text("Deleted items stay here for \(trash.days) days.")) {
                        ForEach(trash.items) { row($0) }
                    }
                    NucleusSection {
                        Button(action: empty) {
                            NucleusRow("Empty Trash", titleColor: Nucleus.danger) {
                                if emptying { ProgressView().controlSize(.small) }
                            }
                        }
                        .buttonStyle(NucleusRowButtonStyle())
                    }
                    .disabled(emptying || !busy.isEmpty)
                }
            } else if let problem {
                VStack(spacing: 16) {
                    NucleusEmptyState("exclamationmark.triangle", title: "Couldn't load the Trash", message: LocalizedStringKey(problem))
                    Button { Task { await load() } } label: { Text("Try again").padding(.horizontal, 24) }
                        .buttonStyle(NucleusSecondaryButtonStyle())
                        .fixedSize()
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 40)
            } else {
                ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(.top, 80)
            }
        }
        .task { await load() }
    }

    private func row(_ item: TrashItem) -> some View {
        let locked = files.isFaceIDLocked(item.ref)
        let kind = FileKind(mime: item.mimeType ?? "")
        let icon = locked ? IconTile("faceid", tint: .indigo)
            : item.type == .folder ? IconTile("folder.fill", tint: .indigo) : IconTile(kind.symbol, tint: kind.tint)
        return NucleusRow(verbatim: locked ? String(localized: "Locked with Face ID") : item.name, subtitle: details(item), icon: icon) {
            if busy.contains(item.id) {
                ProgressView().controlSize(.small)
            } else {
                Menu {
                    Button { restore(item) } label: { Label("Put back", systemImage: "arrow.uturn.backward") }
                    Button(role: .destructive) { deleteForever(item) } label: { DestructiveLabel("Delete forever", systemImage: "trash") }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Nucleus.glyph)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(locked ? Text("Actions") : Text("Actions for \(item.name)"))
                .disabled(emptying)
            }
        }
    }

    private func details(_ item: TrashItem) -> Text {
        let size = Text(verbatim: Formatting.size(item.size) + " · "), left = Text("\(item.daysLeft()) days left")
        return item.type == .folder ? Text("\(item.files) files") + Text(verbatim: " · ") + size + left : size + left
    }

    private func load() async {
        do {
            try await files.loadTrash()
            problem = nil
        } catch {
            if files.trash == nil { problem = error.orbitMessage } else { navigator.fail(error) }
        }
    }

    private func restore(_ item: TrashItem) {
        actions.faceID(item.ref) {
            run(item) {
                try await files.restore(item)
                navigator.show(String(localized: "Put back “\(item.name)”"), icon: "arrow.uturn.backward")
            }
        }
    }

    private func deleteForever(_ item: TrashItem) {
        actions.faceID(item.ref) {
            Task {
                guard await confirmed(String(localized: "Delete “\(item.name)” forever?"), action: String(localized: "Delete forever")) else { return }
                run(item) { try await files.deleteForever(item) }
            }
        }
    }

    private func empty() {
        Task {
            guard await confirmed(String(localized: "Empty the Trash?"), action: String(localized: "Empty Trash")) else { return }
            emptying = true
            defer { emptying = false }
            do {
                try await files.emptyTrash()
                Haptics.success()
            } catch { navigator.fail(error) }
        }
    }

    private func confirmed(_ title: String, action: String) async -> Bool {
        await navigator.confirm(title: title, message: String(localized: "This can't be undone."), actions: [action], destructive: true) == 0
    }

    private func run(_ item: TrashItem, _ work: @escaping () async throws -> Void) {
        busy.insert(item.id)
        Task {
            defer { busy.remove(item.id) }
            do {
                try await work()
                Haptics.success()
            } catch { navigator.fail(error) }
        }
    }
}
