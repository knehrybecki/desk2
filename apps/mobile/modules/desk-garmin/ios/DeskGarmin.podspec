require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
connect_iq_framework = File.join(__dir__, 'Frameworks', 'ConnectIQ.xcframework')

Pod::Spec.new do |s|
  s.name             = 'DeskGarmin'
  s.version          = package['version']
  s.summary          = package['description']
  s.description      = package['description']
  s.license          = package['license']
  s.author           = 'Desk contributors'
  s.homepage         = 'https://example.invalid/desk'
  s.platforms        = { :ios => '16.4' }
  s.swift_version    = '5.9'
  s.source           = { git: 'https://example.invalid/desk.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files     = '*.swift'

  # Optional Connect IQ Mobile SDK XCFramework: only vendored when dropped into ios/Frameworks/.
  # Without it, DeskGarminModule.swift compiles its safe no-op stub so CI stays green.
  if File.exist?(connect_iq_framework)
    s.vendored_frameworks = 'Frameworks/ConnectIQ.xcframework'
  end
end
