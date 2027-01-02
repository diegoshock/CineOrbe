import SwiftUI
import WebKit
import AVKit

@main
struct CineorbeApp: App {
    var body: some Scene { WindowGroup { Home().preferredColorScheme(.dark) } }
}

struct Home: View {
    @AppStorage("address") private var address = ""
    @State private var server: URL?
    @State private var files: [URL] = []
    @State private var message = ""
    @State private var player: AVPlayer?
    private let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    func refresh() {
        files = (try? FileManager.default.contentsOfDirectory(at: documents, includingPropertiesForKeys: nil,options: .skipsHiddenFiles)) ?? []
    }
    var body: some View {
        NavigationStack {
            if let server {
                Browser(url: server, message: $message)
                    .toolbar { Button("Volver") { self.server = nil; refresh() } }
            } else {
                List {
                    Section("Servidor") {
                        TextField("https://cineorbe.ejemplo", text: $address)
                            .autocorrectionDisabled().textInputAutocapitalization(.never).keyboardType(.URL)
                        Button("Conectar") {
                            guard let url = URL(string: address), url.scheme == "https", url.host != nil,
                                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                                  ["","/"].contains(url.path) else { message = "Introduce la dirección HTTPS sin rutas."; return }
                            server = url
                        }
                    }
                    Section("Descargas en este dispositivo") {
                        if files.isEmpty { Text("Descarga un vídeo desde su ficha.").foregroundStyle(.secondary) }
                        ForEach(files, id: \.self) { file in
                            Button(file.lastPathComponent) { player = AVPlayer(url: file) }
                        }.onDelete { indices in
                            for index in indices { try? FileManager.default.removeItem(at: files[index]) }
                            refresh()
                        }
                    }
                }.navigationTitle("Cineorbe").onAppear { refresh() }
            }
        }.tint(.pink)
        .sheet(isPresented: Binding(get: {player != nil}, set: { if !$0 { player?.pause();player = nil } })) {
            VideoPlayer(player: player).onAppear { player?.play() }
        }
        .alert("Cineorbe", isPresented: Binding(get:{!message.isEmpty},set:{if !$0 {message = ""}})) {
            Button("Aceptar") { message = "" }
        } message: { Text(message) }
    }
}
struct Browser: UIViewRepresentable {
    let url: URL
    @Binding var message: String
    func makeCoordinator() -> Delegate { Delegate(self) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: url))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    final class Delegate: NSObject, WKNavigationDelegate, WKDownloadDelegate {
        var parent: Browser
        init(_ parent: Browser) { self.parent = parent }
        func same(_ url: URL?) -> Bool {
            url?.host == parent.url.host && url?.scheme == "https" && url?.port == parent.url.port
        }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard same(action.request.url) else {decisionHandler(.cancel);return}
            decisionHandler(action.shouldPerformDownload && action.request.url?.path.hasPrefix("/media/") == true ? .download : .allow)
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            guard same(response.url), (response as? HTTPURLResponse)?.statusCode == 200 else {completionHandler(nil);return}
            let name = (suggestedFilename as NSString).lastPathComponent
            let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            completionHandler(dir.appendingPathComponent(String(UUID().uuidString.prefix(6))+"-"+name))
        }
        func downloadDidFinish(_ download: WKDownload) { parent.message = "Vídeo guardado en Descargas" }
        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) { parent.message = "No se pudo guardar el vídeo" }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { parent.message = "Comprueba el servidor y su certificado HTTPS." }
    }
}
