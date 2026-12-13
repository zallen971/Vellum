import AVFoundation
import Capacitor
import Foundation
import Speech
import UIKit

/// Transcribes an in-person meeting from the microphone with Apple's speech
/// recognizer, on the iPhone itself where the language supports it.
///
/// JavaScript: `Capacitor.Plugins.NoteSpeech`
///   start({ locale, contextualStrings })   begins listening
///   stop()                                 resolves once the last words are in
///   isAvailable({ locale })                { available, onDevice }
/// Events:
///   "segment" { start, duration, text }    a finished sentence, times in seconds
///   "level"   { rms }                      input loudness, about 4 times a second
///   "notice"  { message }                  something the person should know
@objc(NoteSpeechPlugin)
public class NoteSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NoteSpeechPlugin"
    public let jsName = "NoteSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    /// Each recognition request covers at most this much audio. Apple limits
    /// how long one request may run, so a long meeting is a chain of requests.
    private let chunkSeconds: TimeInterval = 45

    private let engine = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var onDevice = false
    private var contextualStrings: [String] = []
    private var running = false
    private var startedAt = Date()
    private var rotateTimer: Timer?
    private var stopCall: CAPPluginCall?
    private var lastLevel = Date.distantPast
    private var recentErrors: [Date] = []
    private var observers: [NSObjectProtocol] = []

    // MARK: - JavaScript methods

    @objc func isAvailable(_ call: CAPPluginCall) {
        let r = SFSpeechRecognizer(locale: Self.locale(call.getString("locale")))
        call.resolve(["available": r?.isAvailable ?? false, "onDevice": r?.supportsOnDeviceRecognition ?? false])
    }

    @objc func start(_ call: CAPPluginCall) {
        if running {
            call.reject("A recording is already in progress.", "busy")
            return
        }
        let locale = Self.locale(call.getString("locale"))
        contextualStrings = Array((call.getArray("contextualStrings", String.self) ?? []).prefix(100))

        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else {
                    call.reject("Speech recognition is turned off for Note App. Turn it on in Settings → Privacy & Security → Speech Recognition.", "speech_denied")
                    return
                }
                Self.requestMicrophone { granted in
                    DispatchQueue.main.async {
                        guard granted else {
                            call.reject("Note App can't use the microphone. Turn it on in Settings → Privacy & Security → Microphone.", "mic_denied")
                            return
                        }
                        do {
                            try self.begin(locale: locale)
                            call.resolve(["onDevice": self.onDevice])
                        } catch {
                            self.teardown()
                            call.reject("Recording could not start: \(error.localizedDescription)", "start_failed")
                        }
                    }
                }
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.running else {
                call.resolve()
                return
            }
            self.running = false
            self.rotateTimer?.invalidate()
            self.rotateTimer = nil
            self.engine.stop()
            self.engine.inputNode.removeTap(onBus: 0)
            if self.task == nil {
                self.finishStop(call)
                return
            }
            // The final result of the current request arrives shortly after the
            // audio ends; resolve then, or after a few seconds at most.
            self.stopCall = call
            self.request?.endAudio()
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
                guard let self, let pending = self.stopCall else { return }
                self.task?.cancel()
                self.finishStop(pending)
            }
        }
    }

    // MARK: - Recording

    private func begin(locale: Locale) throws {
        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer() else {
            throw Self.error("Speech recognition does not support this phone's language.")
        }
        guard recognizer.isAvailable else {
            throw Self.error("Speech recognition is not available right now. Check your internet connection, or try again in a moment.")
        }
        self.recognizer = recognizer
        onDevice = recognizer.supportsOnDeviceRecognition

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setActive(true, options: .notifyOthersOnDeactivation)

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw Self.error("No microphone is available.")
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self else { return }
            self.request?.append(buffer)
            self.reportLevel(buffer)
        }
        engine.prepare()
        try engine.start()

        running = true
        startedAt = Date()
        recentErrors = []
        newRequest()
        rotateTimer = Timer.scheduledTimer(withTimeInterval: chunkSeconds, repeats: true) { [weak self] _ in
            self?.rotate()
        }
        UIApplication.shared.isIdleTimerDisabled = true // keep the screen on while recording
        observe()
        if !onDevice {
            notifyListeners("notice", data: [
                "message": "This language is transcribed by Apple's servers, so the meeting audio leaves the phone.",
            ])
        }
    }

    /// Starts a recognition request for the audio from now on.
    private func newRequest() {
        guard let recognizer else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = false
        req.taskHint = .dictation
        req.contextualStrings = contextualStrings
        if onDevice { req.requiresOnDeviceRecognition = true }
        if #available(iOS 16.0, *) { req.addsPunctuation = true }
        let offset = Date().timeIntervalSince(startedAt)

        request = req
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let result, result.isFinal {
                for seg in Self.sentences(result.bestTranscription, offset: offset) {
                    self.notifyListeners("segment", data: seg)
                }
            }
            let finished = error != nil || (result?.isFinal ?? false)
            guard finished, req === self.request else { return }
            if self.running {
                // The recognizer ended this request on its own (a long silence,
                // or an error): carry on with a fresh one.
                if let error, !Self.isNoSpeech(error) { self.noteError(error) }
                if self.running { self.newRequest() }
            } else if let call = self.stopCall {
                self.finishStop(call)
            }
        }
    }

    /// Hands the audio over to a new request and lets the current one finish.
    private func rotate() {
        guard running, let old = request else { return }
        newRequest()
        old.endAudio()
    }

    private func finishStop(_ call: CAPPluginCall) {
        stopCall = nil
        teardown()
        call.resolve()
    }

    private func teardown() {
        running = false
        rotateTimer?.invalidate()
        rotateTimer = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request = nil
        task = nil
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
        UIApplication.shared.isIdleTimerDisabled = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func noteError(_ error: Error) {
        let now = Date()
        recentErrors = recentErrors.filter { now.timeIntervalSince($0) < 20 } + [now]
        if recentErrors.count >= 5 {
            notifyListeners("notice", data: ["message": "Speech recognition keeps failing (\(error.localizedDescription)). The recording was stopped."])
            teardown()
        }
    }

    /// A phone call or another app can take the microphone; pick up again after.
    private func observe() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let self, self.running,
                  let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                self.notifyListeners("notice", data: ["message": "Recording paused: another app is using the microphone."])
            } else {
                self.resume()
            }
        })
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.resume()
        })
    }

    private func resume() {
        guard running, !engine.isRunning else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true, options: .notifyOthersOnDeactivation)
            try engine.start()
            let old = request
            newRequest()
            old?.endAudio()
            notifyListeners("notice", data: ["message": "Recording resumed."])
        } catch {
            notifyListeners("notice", data: ["message": "Recording could not resume: \(error.localizedDescription)"])
        }
    }

    private func reportLevel(_ buffer: AVAudioPCMBuffer) {
        let now = Date()
        guard now.timeIntervalSince(lastLevel) > 0.25, let data = buffer.floatChannelData?[0] else { return }
        lastLevel = now
        let n = Int(buffer.frameLength)
        guard n > 0 else { return }
        var sum: Float = 0
        for i in 0..<n { sum += data[i] * data[i] }
        let rms = (sum / Float(n)).squareRoot()
        DispatchQueue.main.async { self.notifyListeners("level", data: ["rms": rms]) }
    }

    // MARK: - Helpers

    /// Splits a finished transcription into sentences with their own times.
    static func sentences(_ t: SFTranscription, offset: TimeInterval) -> [[String: Any]] {
        let text = t.formattedString as NSString
        let words = t.segments
        guard !words.isEmpty else { return [] }
        // Without word timings, keep the whole request as one line.
        if words.allSatisfy({ $0.timestamp == 0 }) {
            let whole = t.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
            return whole.isEmpty ? [] : [["start": offset, "duration": 0, "text": whole]]
        }
        var out: [[String: Any]] = []
        var first = 0
        func line(_ a: Int, _ b: Int) -> String {
            let from = words[a].substringRange.location
            let to = b + 1 < words.count ? words[b + 1].substringRange.location : text.length
            return text.substring(with: NSRange(location: from, length: max(0, to - from)))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        for i in words.indices {
            let last = i == words.count - 1
            let end = words[i].timestamp + words[i].duration
            let gap = last ? 0 : words[i + 1].timestamp - end
            let span = end - words[first].timestamp
            let sentenceEnds = line(i, i).last.map { ".?!".contains($0) } ?? false
            if last || gap > 1.0 || (sentenceEnds && span > 3) || span > 25 {
                let s = line(first, i)
                if !s.isEmpty {
                    out.append(["start": offset + words[first].timestamp, "duration": span, "text": s])
                }
                first = i + 1
            }
        }
        return out
    }

    private static func isNoSpeech(_ error: Error) -> Bool {
        let e = error as NSError
        return e.domain == "kAFAssistantErrorDomain" && (e.code == 1110 || e.code == 216)
    }

    private static func locale(_ id: String?) -> Locale {
        guard let id, !id.isEmpty, id != "auto" else { return Locale.current }
        return Locale(identifier: id.replacingOccurrences(of: "_", with: "-"))
    }

    private static func requestMicrophone(_ done: @escaping (Bool) -> Void) {
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: done)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(done)
        }
    }

    private static func error(_ message: String) -> NSError {
        NSError(domain: "NoteSpeech", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
