// The video reference: AVKit shows an inline player's controls only after a
// tap, which `simctl` cannot send, so this UI test launches the reference
// app with the case, taps the player, waits for the controls and saves a
// screenshot for scripts/replica-references.mjs to crop.
//
// Environment (passed by xcodebuild as TEST_RUNNER_<name>):
//   REFERENCE_CASE  the case's JSON (an entry of ../cases.json)
//   REFERENCE_THEME light or dark
//   REFERENCE_OUT   where to write the full-screen PNG
import XCTest

final class ReferenceUITests: XCTestCase {
  func testTapThenScreenshot() throws {
    let env = ProcessInfo.processInfo.environment
    let app = XCUIApplication()
    app.launchArguments = [
      "-case", env["REFERENCE_CASE"] ?? "{}", "-theme", env["REFERENCE_THEME"] ?? "light",
    ]
    app.launch()
    // Let the player load its first frame, then tap the canvas's centre.
    _ = XCTWaiter.wait(for: [XCTestExpectation(description: "load")], timeout: 2)
    // The canvas starts 200pt down (canvasTop in ReferenceApp.swift).
    let entry =
      (try? JSONSerialization.jsonObject(with: Data((env["REFERENCE_CASE"] ?? "{}").utf8)))
      as? [String: Any] ?? [:]
    let height = (entry["size"] as? [Double])?[1] ?? 64
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
      .withOffset(CGVector(dx: window.frame.width / 2, dy: 200 + height / 2))
      .tap()
    _ = XCTWaiter.wait(for: [XCTestExpectation(description: "controls")], timeout: 1.2)
    let png = XCUIScreen.main.screenshot().pngRepresentation
    let out = env["REFERENCE_OUT"] ?? NSTemporaryDirectory() + "reference.png"
    try png.write(to: URL(fileURLWithPath: out))
  }
}
