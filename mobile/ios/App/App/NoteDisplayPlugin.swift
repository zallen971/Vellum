import Capacitor
import Foundation
import UIKit
#if VELLUM_RESERVED_REGIONS
import SwiftUI
#endif

/// Tells the web layout where the hardware reserves parts of the screen:
/// the fold of the iPhone Duo's inner display while it is partly folded, and
/// the front cameras. The layout keeps controls clear of them.
///
/// JavaScript: `Capacitor.Plugins.NoteDisplay`
///   getRegions()   { supported, width, height, division: [...], occlusion: [...] }
/// Events:
///   "regions"      the same object, whenever the regions change
/// Each region is { x, y, width, height, active } in web pixels (points),
/// measured from the top-left corner of the web view. "division" regions are
/// folds; "occlusion" regions cover content (cameras, the Dynamic Island).
///
/// Reading regions needs Apple's ReservedRegion API (iOS 27.1 SDK, so Xcode
/// 27.1 or newer). Built with an older Xcode, or running on an older iOS or
/// another iPhone, getRegions reports { supported: false } and the app keeps
/// its usual layout.
@objc(NoteDisplayPlugin)
public class NoteDisplayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NoteDisplayPlugin"
    public let jsName = "NoteDisplay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getRegions", returnType: CAPPluginReturnPromise),
    ]

    private var latest: [String: Any] = ["supported": false]

    override public func load() {
        #if VELLUM_RESERVED_REGIONS
        if #available(iOS 27.1, *) {
            // The web view is still being set up while plugins load.
            DispatchQueue.main.async { [weak self] in self?.installReporter() }
        }
        #endif
    }

    @objc func getRegions(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.latest) }
    }

    fileprivate func publish(_ snapshot: [String: Any]) {
        latest = snapshot
        notifyListeners("regions", data: snapshot)
    }

    #if VELLUM_RESERVED_REGIONS
    @available(iOS 27.1, *)
    private func installReporter() {
        guard let parent = bridge?.viewController, let root = parent.view else { return }
        // An invisible SwiftUI view laid over the whole web view. It never
        // takes touches; it only reads the reserved regions where it sits.
        let host = UIHostingController(rootView: ReservedRegionReporter { [weak self] snapshot in
            self?.publish(snapshot.dictionary)
        })
        host.view.backgroundColor = .clear
        host.view.isUserInteractionEnabled = false
        host.view.frame = root.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        parent.addChild(host)
        root.addSubview(host.view)
        host.didMove(toParent: parent)
    }
    #endif
}

#if VELLUM_RESERVED_REGIONS
@available(iOS 27.1, *)
private struct RegionSnapshot: Equatable {
    struct Box: Equatable {
        let x: Double, y: Double, width: Double, height: Double
        let active: Bool

        init(_ region: ReservedRegion) {
            x = region.frame.minX
            y = region.frame.minY
            width = region.frame.width
            height = region.frame.height
            active = region.isActive
        }

        var dictionary: [String: Any] {
            ["x": x, "y": y, "width": width, "height": height, "active": active]
        }
    }

    let width: Double
    let height: Double
    let division: [Box]
    let occlusion: [Box]

    init(_ proxy: GeometryProxy) {
        width = proxy.size.width
        height = proxy.size.height
        // .fixed: web pages place things from the left edge, so frames must
        // not be mirrored for right-to-left languages.
        division = proxy.reservedRegions(kind: .division, options: .includeInactive,
                                         layoutDirectionBehavior: .fixed).map(Box.init)
        occlusion = proxy.reservedRegions(kind: .occlusion, options: .includeInactive,
                                          layoutDirectionBehavior: .fixed).map(Box.init)
    }

    var dictionary: [String: Any] {
        [
            "supported": true,
            "width": width,
            "height": height,
            "division": division.map(\.dictionary),
            "occlusion": occlusion.map(\.dictionary),
        ]
    }
}

@available(iOS 27.1, *)
private struct ReservedRegionReporter: View {
    let report: (RegionSnapshot) -> Void

    var body: some View {
        GeometryReader { proxy in
            let snapshot = RegionSnapshot(proxy)
            Color.clear
                .onAppear { report(snapshot) }
                .onChange(of: snapshot) { _, latest in report(latest) }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}
#endif
