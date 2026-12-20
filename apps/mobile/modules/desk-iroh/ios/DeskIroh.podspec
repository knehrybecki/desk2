require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'DeskIroh'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'Desk'
  s.homepage       = 'https://example.invalid/desk'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://example.invalid/desk.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.{h,m,swift}'
  # Built by native/build-ios.sh (Rust staticlib for device + simulator).
  s.vendored_frameworks = 'DeskIroh.xcframework'
  s.frameworks = 'SystemConfiguration', 'Security', 'CoreFoundation', 'Network'
  s.libraries = 'resolv', 'c++'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
