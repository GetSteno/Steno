import CoreGraphics
import XCTest
@testable import StenoAudioKit

final class HotkeyMonitorTests: XCTestCase {
    func testKeyCodeMapping() {
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 56), .shift)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 60), .shift)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 59), .ctrl)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 62), .ctrl)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 58), .alt)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 61), .alt)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 55), .cmd)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 54), .cmd)
        XCTAssertEqual(HotkeyMonitor.modifier(forKeyCode: 63), .fn)
        XCTAssertNil(HotkeyMonitor.modifier(forKeyCode: 0))
    }

    func testDownOrUpFromFlags() {
        XCTAssertTrue(HotkeyMonitor.isDown(keyCode: 58, flags: .maskAlternate))
        XCTAssertFalse(HotkeyMonitor.isDown(keyCode: 58, flags: []))
        XCTAssertTrue(HotkeyMonitor.isDown(keyCode: 56, flags: .maskShift))
        XCTAssertFalse(HotkeyMonitor.isDown(keyCode: 60, flags: .maskAlternate))
        XCTAssertTrue(HotkeyMonitor.isDown(keyCode: 59, flags: .maskControl))
        XCTAssertTrue(HotkeyMonitor.isDown(keyCode: 55, flags: .maskCommand))
        XCTAssertTrue(HotkeyMonitor.isDown(keyCode: 63, flags: .maskSecondaryFn))
        XCTAssertFalse(HotkeyMonitor.isDown(keyCode: 63, flags: []))
        // Not a modifier key code: never down.
        XCTAssertFalse(HotkeyMonitor.isDown(keyCode: 0, flags: .maskShift))
    }
}
