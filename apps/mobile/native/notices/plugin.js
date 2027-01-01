/**
 * Adds the extension `DeskNotices` to the generated Xcode project: it writes the name of the computer over a
 * notification (`NoticeNames.swift`). The app and the extension share the names through an app group.
 */
const fs = require('node:fs');
const path = require('node:path');
const { IOSConfig, withDangerousMod, withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');

const NAME = 'DeskNotices';
const SOURCE = 'NoticeNames.swift';
const INTENT = 'DictateToDesk.swift';

const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
const INFO = plist(`	<key>CFBundleDevelopmentRegion</key>
	<string>$(DEVELOPMENT_LANGUAGE)</string>
	<key>CFBundleDisplayName</key>
	<string>Desk</string>
	<key>CFBundleExecutable</key>
	<string>$(EXECUTABLE_NAME)</string>
	<key>CFBundleIdentifier</key>
	<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>$(PRODUCT_NAME)</string>
	<key>CFBundlePackageType</key>
	<string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
	<key>CFBundleShortVersionString</key>
	<string>$(MARKETING_VERSION)</string>
	<key>CFBundleVersion</key>
	<string>$(CURRENT_PROJECT_VERSION)</string>
	<key>NSExtension</key>
	<dict>
		<key>NSExtensionPointIdentifier</key>
		<string>com.apple.usernotifications.service</string>
		<key>NSExtensionPrincipalClass</key>
		<string>$(PRODUCT_MODULE_NAME).NoticeNames</string>
	</dict>`);

const groupOf = (config) => `group.${config.ios.bundleIdentifier}`;

/** The Xcode project of the app gets one more target. Apart from the plugin so that a test can call it. */
function addExtension(project, { bundleIdentifier, version, buildNumber }) {
  if (project.pbxTargetByName(NAME)) return project;
  // Without these sections `xcode` forgets the dependency of the app on its extension, and says nothing.
  const { objects } = project.hash.project;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const target = project.addTarget(NAME, 'app_extension', NAME, `${bundleIdentifier}.notices`);
  project.addBuildPhase([SOURCE], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
  project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
  const group = project.addPbxGroup([SOURCE, `${NAME}-Info.plist`, `${NAME}.entitlements`], NAME, NAME);
  project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
  const all = Object.values(project.pbxXCBuildConfigurationSection()).filter((one) => one?.buildSettings);
  const least = all.find((one) => one.buildSettings.IPHONEOS_DEPLOYMENT_TARGET)?.buildSettings.IPHONEOS_DEPLOYMENT_TARGET ?? '16.4';
  for (const { buildSettings } of all) {
    if (buildSettings.PRODUCT_NAME !== `"${NAME}"`) continue;
    Object.assign(buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES', CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`, CODE_SIGN_STYLE: 'Automatic',
      // Apple refuses an extension with another version than its app.
      MARKETING_VERSION: version, CURRENT_PROJECT_VERSION: buildNumber,
      IPHONEOS_DEPLOYMENT_TARGET: least, SWIFT_VERSION: '5.0', TARGETED_DEVICE_FAMILY: '"1,2"',
    });
  }
  return project;
}

const withNotices = (config) => {
  const group = groupOf(config);
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults['com.apple.security.application-groups'] = [group];
    return mod;
  });
  config = withDangerousMod(config, ['ios', (mod) => {
    const folder = path.join(mod.modRequest.platformProjectRoot, NAME);
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(path.join(__dirname, SOURCE), path.join(folder, SOURCE));
    fs.writeFileSync(path.join(folder, `${NAME}-Info.plist`), INFO);
    fs.writeFileSync(path.join(folder, `${NAME}.entitlements`), plist(`	<key>com.apple.security.application-groups</key>
	<array>
		<string>${group}</string>
	</array>`));
    return mod;
  }]);
  return withXcodeProject(config, (mod) => {
    // App Intents metadata belongs to the application, not the notification service extension.
    const project = mod.modResults;
    const groupName = mod.modRequest.projectName;
    const filepath = path.join(groupName, INTENT);
    fs.copyFileSync(path.join(__dirname, INTENT), path.join(mod.modRequest.platformProjectRoot, filepath));
    if (!project.hasFile(filepath)) {
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({ project, groupName, filepath, targetUuid: project.getFirstTarget().uuid });
    }
    addExtension(mod.modResults, { bundleIdentifier: mod.ios.bundleIdentifier, version: mod.version, buildNumber: mod.ios.buildNumber ?? '1' });
    return mod;
  });
};
module.exports = withNotices;
