import Capacitor
import UIKit

/// The app's web view, with Note App's own native plugins registered.
class NoteAppViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(NoteSpeechPlugin())
    }
}
