require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'UltrasonicAudio'
  s.version        = package['version']
  s.summary        = 'Raw PCM capture for near-ultrasonic attendance beacons'
  s.description    = 'Captures uncompressed 44.1/48 kHz mono PCM buffers via AVAudioEngine in measurement mode.'
  s.license        = 'MIT'
  s.author         = 'PW Attendance'
  s.homepage       = 'https://attendance.nitishsingh.in'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.4'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
