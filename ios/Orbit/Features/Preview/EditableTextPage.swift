import NucleusUI
import SwiftUI

/// A .txt file in the pager that can be edited in place. Saving replaces the file, so `replaced` hands the pager the new one.
struct EditableTextPage: View {
    let file: OrbitFile
    @Binding var unsaved: Bool
    let replaced: (OrbitFile) -> Void
    @Environment(FilesStore.self) private var files
    @Environment(Navigator.self) private var navigator
    @State private var text = ""
    @State private var original: String?
    @State private var readOnly = false
    @State private var locked = false
    @State private var problem: String?
    @State private var saving = false
    @State private var loaded: String?

    private var dirty: Bool { original.map { $0 != text } ?? false }

    var body: some View {
        Group {
            if readOnly {
                // Not UTF-8: editing would rewrite its characters, so it stays a read-only preview.
                TextPreview(file: file)
            } else if original != nil {
                TextEditor(text: $text)
                    .font(.system(size: 16))
                    .foregroundStyle(.white.opacity(0.9))
                    .scrollContentBackground(.hidden)
                    .padding(12)
                    .accessibilityLabel("Text")
            } else if locked {
                LockedPreview(file: file)
            } else if let problem {
                PreviewProblem(message: problem)
            } else {
                ProgressView().tint(.white).controlSize(.large)
            }
        }
        .overlay(alignment: .bottom) {
            if dirty {
                Button { save() } label: { Text("Save").padding(.horizontal, 32) }
                    .buttonStyle(NucleusPrimaryButtonStyle())
                    .fixedSize()
                    .disabled(saving || text.isEmpty)
                    .padding(.bottom, 12)
            }
        }
        .onChange(of: dirty) { _, now in unsaved = now }
        .task(id: key) { await load() }
    }

    private var key: String { "\(file.id)-\(file.updatedAt)" }

    private func load() async {
        // The task runs again on every return to this page, which would overwrite unsaved typing.
        guard loaded != key else { return }
        do {
            let data = try await files.data(for: file)
            guard let decoded = String(data: data, encoding: .utf8) else {
                readOnly = true
                return
            }
            text = decoded
            original = decoded
            loaded = key
        } catch OrbitError.forbidden {
            locked = true
        } catch {
            if !Task.isCancelled { problem = error.orbitMessage }
        }
    }

    private func save() {
        guard dirty, !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                let saved = try await files.saveText(text, as: file.filename, in: file.folderId, replacing: file)
                Haptics.success()
                replaced(saved)
            } catch {
                Haptics.error()
                navigator.fail(error)
            }
        }
    }
}
