import UIKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}

// MARK: - Lecture de texte native (Apple Vision), hors ligne, pour le Manifeste

import Vision

@objc(LectureTextePlugin)
public class LectureTextePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LectureTextePlugin"
    public let jsName = "LectureTexte"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "lire", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "codes", returnType: CAPPluginReturnPromise)
    ]

    /// Codes-barres et QR codes d'une image (colis)
    @objc func codes(_ call: CAPPluginCall) {
        guard var b64 = call.getString("image") else { call.reject("image manquante"); return }
        if let comma = b64.firstIndex(of: ","), b64.hasPrefix("data:") { b64 = String(b64[b64.index(after: comma)...]) }
        guard let data = Data(base64Encoded: b64), let img = UIImage(data: data), let cg = img.cgImage else {
            call.reject("image illisible"); return
        }
        DispatchQueue.global(qos: .userInitiated).async {
            let req = VNDetectBarcodesRequest { request, error in
                if let error = error { call.reject(error.localizedDescription); return }
                let obs = (request.results as? [VNBarcodeObservation]) ?? []
                call.resolve(["codes": obs.compactMap { $0.payloadStringValue }])
            }
            let handler = VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:])
            do { try handler.perform([req]) } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func lire(_ call: CAPPluginCall) {
        guard var b64 = call.getString("image") else { call.reject("image manquante"); return }
        if let comma = b64.firstIndex(of: ","), b64.hasPrefix("data:") { b64 = String(b64[b64.index(after: comma)...]) }
        guard let data = Data(base64Encoded: b64), let img = UIImage(data: data), let cg = img.cgImage else {
            call.reject("image illisible"); return
        }
        DispatchQueue.global(qos: .userInitiated).async {
            let req = VNRecognizeTextRequest { request, error in
                if let error = error { call.reject(error.localizedDescription); return }
                let obs = (request.results as? [VNRecognizedTextObservation]) ?? []
                var lignes: [[String: Any]] = []
                for o in obs {
                    guard let c = o.topCandidates(1).first else { continue }
                    let r = o.boundingBox // repère Vision : origine en bas à gauche, valeurs 0…1
                    lignes.append([
                        "text": c.string,
                        "conf": Double(c.confidence),
                        "x": Double(r.minX), "y": Double(1 - r.maxY),
                        "w": Double(r.width), "h": Double(r.height)
                    ])
                }
                call.resolve(["lignes": lignes])
            }
            req.recognitionLevel = .accurate
            req.usesLanguageCorrection = true
            req.recognitionLanguages = ["fr-FR", "en-US"]
            if #available(iOS 16.0, *) { req.automaticallyDetectsLanguage = false }
            let handler = VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:])
            do { try handler.perform([req]) } catch { call.reject(error.localizedDescription) }
        }
    }
}


// MARK: - Assistant vocal : reconnaissance de la parole Apple, dans le téléphone quand c'est possible

import Speech
import AVFoundation

@objc(VoixPlugin)
public class VoixPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VoixPlugin"
    public let jsName = "Voix"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ecouter", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "arreter", returnType: CAPPluginReturnPromise)
    ]
    private let moteur = AVAudioEngine()
    private var requete: SFSpeechAudioBufferRecognitionRequest?
    private var tache: SFSpeechRecognitionTask?
    private var appel: CAPPluginCall?
    private var texte = ""
    private var silence: Timer?
    private var limite: Timer?

    @objc func ecouter(_ call: CAPPluginCall) {
        if appel != nil { finir() }
        SFSpeechRecognizer.requestAuthorization { st in
            guard st == .authorized else { call.reject("parole refusée"); return }
            AVAudioSession.sharedInstance().requestRecordPermission { ok in
                guard ok else { call.reject("micro refusé"); return }
                DispatchQueue.main.async { self.demarrer(call) }
            }
        }
    }

    @objc func arreter(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.finir(); call.resolve() }
    }

    private func demarrer(_ call: CAPPluginCall) {
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "fr-FR")), rec.isAvailable else { call.reject("reconnaissance indisponible"); return }
        let ses = AVAudioSession.sharedInstance()
        do {
            try ses.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
            try ses.setActive(true, options: .notifyOthersOnDeactivation)
        } catch { call.reject(error.localizedDescription); return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        requete = req; appel = call; texte = ""
        let entree = moteur.inputNode
        let fmt = entree.outputFormat(forBus: 0)
        entree.removeTap(onBus: 0)
        entree.installTap(onBus: 0, bufferSize: 1024, format: fmt) { buf, _ in self.requete?.append(buf) }
        moteur.prepare()
        do { try moteur.start() } catch { appel = nil; call.reject(error.localizedDescription); return }
        tache = rec.recognitionTask(with: req) { res, err in
            DispatchQueue.main.async {
                if let res = res {
                    self.texte = res.bestTranscription.formattedString
                    self.notifyListeners("partiel", data: ["texte": self.texte])
                    self.silence?.invalidate()
                    self.silence = Timer.scheduledTimer(withTimeInterval: 1.3, repeats: false) { _ in self.finir() }
                    if res.isFinal { self.finir() }
                } else if err != nil { self.finir() }
            }
        }
        let max = call.getDouble("max") ?? 8
        limite = Timer.scheduledTimer(withTimeInterval: max, repeats: false) { _ in self.finir() }
    }

    private func finir() {
        silence?.invalidate(); limite?.invalidate(); silence = nil; limite = nil
        if moteur.isRunning { moteur.stop(); moteur.inputNode.removeTap(onBus: 0) }
        requete?.endAudio(); tache?.cancel(); requete = nil; tache = nil
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers, .mixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if let c = appel { appel = nil; c.resolve(["texte": texte]) }
    }
}

// MARK: - Caméra native (la caméra du navigateur interne ne marche pas de façon fiable dans l'app)

import CoreImage

public class CameraFluxPlugin: CAPPlugin, CAPBridgedPlugin, AVCaptureVideoDataOutputSampleBufferDelegate {
    public let identifier = "CameraFluxPlugin"
    public let jsName = "CameraFlux"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "frame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise)
    ]
    private var session: AVCaptureSession?
    private let q = DispatchQueue(label: "casario.camera")
    private let lock = NSLock()
    private var last: CIImage?
    private let ctx = CIContext()
    private var lastCopy: CFTimeInterval = 0

    @objc func start(_ call: CAPPluginCall) {
        let go = {
            self.q.async {
                if self.session != nil { call.resolve(); return }
                guard let dev = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                      let input = try? AVCaptureDeviceInput(device: dev) else { call.reject("camera introuvable"); return }
                let s = AVCaptureSession()
                s.sessionPreset = s.canSetSessionPreset(.hd1920x1080) ? .hd1920x1080 : .high
                if s.canAddInput(input) { s.addInput(input) }
                let out = AVCaptureVideoDataOutput()
                out.alwaysDiscardsLateVideoFrames = true
                out.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
                out.setSampleBufferDelegate(self, queue: self.q)
                if s.canAddOutput(out) { s.addOutput(out) }
                if let c = out.connection(with: .video) {
                    if #available(iOS 17.0, *) { if c.isVideoRotationAngleSupported(90) { c.videoRotationAngle = 90 } }
                    else if c.isVideoOrientationSupported { c.videoOrientation = .portrait }
                }
                if (try? dev.lockForConfiguration()) != nil {
                    if dev.isFocusModeSupported(.continuousAutoFocus) { dev.focusMode = .continuousAutoFocus }
                    if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
                    if dev.isAutoFocusRangeRestrictionSupported { dev.autoFocusRangeRestriction = .near }
                    dev.unlockForConfiguration()
                }
                s.startRunning()
                self.session = s
                call.resolve()
            }
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: go()
        case .notDetermined: AVCaptureDevice.requestAccess(for: .video) { ok in if ok { go() } else { call.reject("refus") } }
        default: call.reject("refus")
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        q.async {
            self.session?.stopRunning(); self.session = nil
            self.lock.lock(); self.last = nil; self.lock.unlock()
            call.resolve()
        }
    }

    public func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = CACurrentMediaTime()
        if now - lastCopy < 0.08 { return } // ~12 images/s suffisent
        lastCopy = now
        guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let img = CIImage(cvPixelBuffer: pb)
        // copie : le tampon de la caméra est réutilisé
        guard let cg = ctx.createCGImage(img, from: img.extent) else { return }
        lock.lock(); last = CIImage(cgImage: cg); lock.unlock()
    }

    private func current() -> CIImage? { lock.lock(); defer { lock.unlock() }; return last }

    /// Dernière image de la caméra en JPEG, largeur demandée (aperçu ou photo pleine taille)
    @objc func frame(_ call: CAPPluginCall) {
        let w = CGFloat(call.getInt("w") ?? 480), qual = CGFloat(call.getDouble("q") ?? 0.6)
        DispatchQueue.global(qos: .userInitiated).async {
            guard let img = self.current() else { call.resolve(["image": ""]); return }
            let k = min(1, w / img.extent.width)
            let small = k < 1 ? img.transformed(by: CGAffineTransform(scaleX: k, y: k)) : img
            guard let cs = CGColorSpace(name: CGColorSpace.sRGB),
                  let data = self.ctx.jpegRepresentation(of: small, colorSpace: cs, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: qual]) else {
                call.resolve(["image": ""]); return
            }
            call.resolve(["image": "data:image/jpeg;base64," + data.base64EncodedString(), "w": Int(small.extent.width), "h": Int(small.extent.height)])
        }
    }

    /// Codes-barres sur l'image en cours (scanner de colis)
    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            guard let img = self.current(), let cg = self.ctx.createCGImage(img, from: img.extent) else { call.resolve(["codes": []]); return }
            let req = VNDetectBarcodesRequest()
            try? VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:]).perform([req])
            let obs = req.results ?? []
            call.resolve(["codes": obs.compactMap { $0.payloadStringValue }])
        }
    }
}

/// Écran principal de Capacitor, avec nos plugins maison enregistrés
class CasarioViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LectureTextePlugin())
        bridge?.registerPluginInstance(VoixPlugin())
        bridge?.registerPluginInstance(CameraFluxPlugin())
    }
}
