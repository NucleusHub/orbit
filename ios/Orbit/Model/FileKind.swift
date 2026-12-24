import Foundation
import NucleusUI

/// The web client's file types (`getFileTypeInfo`), by MIME type.
enum FileKind: Equatable {
    case image, video, audio, pdf, archive, code, text, other

    init(mime: String) {
        let m = mime.lowercased()
        if m.hasPrefix("image/") { self = .image }
        else if m.hasPrefix("video/") { self = .video }
        else if m.hasPrefix("audio/") { self = .audio }
        else if m == "application/pdf" { self = .pdf }
        else if ["zip", "tar", "rar", "7z"].contains(where: m.contains) { self = .archive }
        else if m.contains("officedocument") { self = .other }
        else if ["javascript", "json", "html", "css", "xml", "typescript"].contains(where: m.contains) { self = .code }
        else if m.hasPrefix("text/") { self = .text }
        else if m.contains("yaml") { self = .code }
        else { self = .other }
    }

    var symbol: String {
        switch self {
        case .image: "photo"
        case .video: "film"
        case .audio: "music.note"
        case .pdf: "doc.richtext"
        case .archive: "archivebox"
        case .code: "chevron.left.forwardslash.chevron.right"
        case .text: "doc.text"
        case .other: "doc"
        }
    }

    var tint: NucleusTint {
        switch self {
        case .image: .emerald
        case .video: .violet
        case .audio: .pink
        case .pdf: .rose
        case .archive: .amber
        case .code: .sky
        case .text, .other: .slate
        }
    }

    var hasTextPreview: Bool { self == .text || self == .code }

    private static let imagesNeedingConversion: Set<String> = ["image/heic", "image/heif", "image/tiff"]

    /// `canConvertMedia`: videos and HEIC/HEIF/TIFF photos the server hasn't converted or queued yet.
    static func canConvert(mime: String, status: TranscodeStatus) -> Bool {
        if status == .done || status.isActive { return false }
        return mime.hasPrefix("video/") || imagesNeedingConversion.contains(mime)
    }
}

extension OrbitFile {
    var canConvert: Bool { FileKind.canConvert(mime: mimeType, status: transcodeStatus) }

    private static let textExtensions = Set("""
        txt md markdown csv tsv log ini cfg conf config env properties editorconfig gitignore json jsonc yml yaml toml xml xaml csproj props targets
        sln plist html htm css scss sass less js mjs cjs jsx ts mts tsx vue svelte cs java kt gradle c h cpp hpp m mm swift go rs py rb php pl lua r
        sh bash zsh bat cmd ps1 sql diff patch srt vtt mcfunction mcmeta tex reg url nfo
        """.split(whereSeparator: \.isWhitespace).map(String.init))

    /// Text whatever type it was uploaded with; `.ts`, for one, arrives as a video.
    var showsAsText: Bool { kind.hasTextPreview || Self.textExtensions.contains(fileExtension) }

    /// Plain .txt files the app can rewrite. Protected or shared files are left out: a save makes a new file id, which would drop their settings.
    var isEditableText: Bool {
        canEdit && !protected && !shared && fileExtension == "txt"
    }
}
