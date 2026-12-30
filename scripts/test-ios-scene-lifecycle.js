// 1.0.75（Build 568）用 iOS 27 SDK 打包、沒有宣告場景，在 iOS 27 一打開就閃退被退審（2026-12-20）。
// 這支守住兩件事：App 有照新規矩啟動；正式打包一定先在模擬器打開過才上傳。
const assert = require('assert');
const fs = require('fs');

const read = (file) => fs.readFileSync(file, 'utf8');
const plist = read('ios/App/App/Info.plist');
const scene = read('ios/App/App/SceneDelegate.swift');
const app = read('ios/App/App/AppDelegate.swift');
const project = read('ios/App/App.xcodeproj/project.pbxproj');
const release = read('.github/workflows/ios-release.yml');
const check = read('.github/workflows/ios-launch-check.yml');

const manifest = (plist.match(/<key>UIApplicationSceneManifest<\/key>\s*<dict>([\s\S]*?)<\/array>/) || [])[1] || '';
assert(manifest.includes('UIWindowSceneSessionRoleApplication'), 'Info.plist must declare the window scene (iOS 27 SDK builds crash on launch without it)');
assert(manifest.includes('$(PRODUCT_MODULE_NAME).SceneDelegate'), 'The window scene must use SceneDelegate');
assert(/<key>UISceneStoryboardFile<\/key>\s*<string>Main<\/string>/.test(manifest), 'The window scene must load Main.storyboard');
assert(/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/.test(manifest), 'One window only: a second one would start a second web app');
assert.strictEqual((project.match(/SceneDelegate\.swift in Sources/g) || []).length, 2, 'SceneDelegate.swift must be compiled into the App target');

// 場景啟動後，系統不再呼叫 AppDelegate 的這幾支；留在那裡等於沒有作用
for (const dead of ['applicationWillResignActive', 'applicationDidEnterBackground', 'applicationDidBecomeActive', 'open url: URL', 'continue userActivity']) {
  assert(!app.includes(dead), `AppDelegate must not implement "${dead}": it is never called with scenes, use SceneDelegate`);
}
for (const [needle, why] of [
  ['sceneWillResignActive', 'privacy cover when leaving the foreground'],
  ['sceneDidBecomeActive', 'privacy cover removed when back'],
  ['GIDSignIn.sharedInstance.handle', 'Google sign-in return'],
  ['SceneDelegateProxy.shared.scene(scene, openURLContexts:', 'links that open the App'],
  ['SceneDelegateProxy.shared.scene(scene, willConnectTo:', 'links that start the App'],
  ['SceneDelegateProxy.shared.scene(scene, continue:', 'universal links'],
  ['connectionOptions.notificationResponse', 'notification tap that starts the App'],
]) assert(scene.includes(needle), `SceneDelegate must handle: ${why}`);

// 沐寧只有淺色畫面。手機開深色模式時，系統會在頂端疊一層黑色漸層、把時間變成白字（Edward 2026-12-30 在 iPhone 上看到）。
// 兩件事一起守：App 固定用淺色外觀；網頁還沒畫好時露出來的底色也是淺色，不用系統底色（深色模式是黑的）。
assert(/<key>UIUserInterfaceStyle<\/key>\s*<string>Light<\/string>/.test(plist), 'Info.plist must lock the App to the light appearance (dark gradient and white clock over a light page otherwise)');
const shell = JSON.parse(read('capacitor.config.json'));
assert.strictEqual(shell.ios && shell.ios.backgroundColor, shell.plugins.SplashScreen.backgroundColor, 'capacitor.config.json ios.backgroundColor must be set to the page ground (system black shows through at the top otherwise)');

const at = (text) => { const i = release.indexOf(text); assert(i > 0, `ios-release.yml is missing: ${text}`); return i; };
const launch = at('bash scripts/ios-launch-check.sh');
assert(launch > at('npm run ios:archive') && launch < at('- name: Export and upload App Store package (cloud-managed'), 'The release must open the App in a simulator before uploading');
const runner = (text) => (text.match(/runs-on:\s*(\S+)/) || [])[1];
assert.strictEqual(runner(check), runner(release), 'The launch check must use the same macOS/Xcode image as the release');

console.log('PASS iOS scene lifecycle and launch gate');
