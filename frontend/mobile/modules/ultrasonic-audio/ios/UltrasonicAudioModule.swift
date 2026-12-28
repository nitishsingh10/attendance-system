import AVFoundation
import ExpoModulesCore

public class UltrasonicAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("UltrasonicAudio")

    AsyncFunction("hasAudioPermissionAsync") { () -> Bool in
      return AVAudioSession.sharedInstance().recordPermission == .granted
    }

    AsyncFunction("requestAudioPermissionAsync") { (promise: Promise) in
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        promise.resolve(granted)
      }
    }

    AsyncFunction("recordPcmAsync") { (durationMs: Int, promise: Promise) in
      let session = AVAudioSession.sharedInstance()
      guard session.recordPermission == .granted else {
        promise.reject("E_MIC_PERMISSION", "Microphone permission is required.")
        return
      }

      let clampedMs = max(400, min(4000, durationMs))

      DispatchQueue.global(qos: .userInitiated).async {
        let engine = AVAudioEngine()
        do {
          try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .mixWithOthers])
          try session.setActive(true)

          let inputNode = engine.inputNode
          let hwFormat = inputNode.inputFormat(forBus: 0)
          let sampleRate = Int(hwFormat.sampleRate > 0 ? hwFormat.sampleRate : 48000)
          let targetSamples = (sampleRate * clampedMs) / 1000

          var collected = Data(capacity: targetSamples * 2)
          let lock = NSLock()
          var finished = false

          inputNode.installTap(onBus: 0, bufferSize: 2048, format: hwFormat) { buffer, _ in
            lock.lock()
            defer { lock.unlock() }
            if finished { return }

            guard let channelData = buffer.floatChannelData?[0] else { return }
            let frameCount = Int(buffer.frameLength)
            for i in 0..<frameCount {
              if collected.count >= targetSamples * 2 {
                finished = true
                break
              }
              let clamped = max(-1.0, min(1.0, channelData[i]))
              var sample = Int16(clamped * 32767.0).littleEndian
              collected.append(Data(bytes: &sample, count: 2))
            }
          }

          try engine.start()
          let deadline = Date().addingTimeInterval(Double(clampedMs + 800) / 1000.0)
          while Date() < deadline {
            lock.lock()
            let done = finished || collected.count >= targetSamples * 2
            lock.unlock()
            if done { break }
            Thread.sleep(forTimeInterval: 0.03)
          }

          inputNode.removeTap(onBus: 0)
          engine.stop()

          lock.lock()
          let b64 = collected.base64EncodedString()
          lock.unlock()

          promise.resolve([
            "sampleRate": sampleRate,
            "pcmBase64": b64
          ])
        } catch {
          engine.inputNode.removeTap(onBus: 0)
          engine.stop()
          promise.reject("E_AUDIO_CAPTURE", error.localizedDescription)
        }
      }
    }
  }
}
