import Capacitor
import UIKit

/// The app's web view, with Vellum's own native plugins registered.
class NoteAppViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(NoteSpeechPlugin())
        bridge?.registerPluginInstance(NoteDisplayPlugin())
    }
}
