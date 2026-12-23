import NucleusUI
import SwiftUI

/// Writes a new .txt file in a folder. Existing text files are edited in their preview.
struct TextEditorSheet: View {
    let parentID: String?
    @Environment(FilesStore.self) private var files
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var text = ""
    @State private var saving = false
    @State private var problem: String?

    /// The name on the server: the typed name with `.txt` added, or "Untitled" when left empty.
    private var filename: String {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let stem = typed.isEmpty ? String(localized: "Untitled") : typed
        return stem.lowercased().hasSuffix(".txt") ? stem : stem + ".txt"
    }

    private var canSave: Bool { !saving && !text.isEmpty }

    var body: some View {
        NucleusSheetPage("New text file", confirmTitle: "Save", canConfirm: canSave, onCancel: { dismiss() }, onConfirm: save) {
            VStack(spacing: 20) {
                NucleusSection {
                    NucleusField("Name", text: $name, prompt: String(localized: "Untitled"))
                }
                NucleusSection(footer: problem.map { Text(verbatim: $0).foregroundStyle(Nucleus.danger) }) {
                    TextEditor(text: $text)
                        .font(.system(size: 16))
                        .foregroundStyle(Nucleus.primaryText)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 360)
                        .padding(12)
                        .accessibilityLabel("Text")
                }
            }
        }
        .presentationDetents([.large])
    }

    private func save() {
        guard canSave else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await files.saveText(text, as: filename, in: parentID)
                Haptics.success()
                dismiss()
            } catch {
                Haptics.error()
                problem = error.orbitMessage
            }
        }
    }
}
