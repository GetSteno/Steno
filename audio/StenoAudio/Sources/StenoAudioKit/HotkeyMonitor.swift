// Watches the keyboard for double-press shortcuts (`hotkeys` command) with a listen-only
// CGEvent tap, and feeds `HotkeyMatcher`.
//
// - The tap is listen-only: the callback returns the event unchanged, so no key is swallowed.
// - It needs the Accessibility permission (no entitlement). Without it `CGEvent.tapCreate`
//   returns nil: the monitor logs it and tries again on the next `hotkeys` or `permissions`
//   command.
// - Privacy: only modifier changes and "some other key went down" reach the matcher. Key codes
//   of regular keys and characters are never read, stored, logged or sent. The log never holds
//   more than `hotkey <id> pressed`.
// - Threading: the tap sits on the main run loop, so its callback, the matcher and the tap's
//   state all live on the main thread. The public methods may be called from any thread
//   (the `Controller` actor calls them): they hop to the main queue first.

import ApplicationServices
import CoreGraphics
import Foundation

final class HotkeyMonitor {
    private let send: (OutgoingMessage) -> Void
    private var bindings: [HotkeyBinding] = []
    private var matcher = HotkeyMatcher(bindings: [])
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    /// The missing-permission warning was already logged since the last `update`.
    private var unavailableLogged = false

    init(send: @escaping (OutgoingMessage) -> Void) {
        self.send = send
    }

    deinit {
        // Only the main thread touches the tap; deinit of a process-long object is a formality.
        removeTap()
    }

    /// Replaces the watched bindings: ends any held hotkey, then creates, keeps or removes the tap.
    func update(_ bindings: [HotkeyBinding]) {
        onMain { [self] in
            emit(matcher.releaseAll())
            self.bindings = bindings
            matcher = HotkeyMatcher(bindings: bindings)
            unavailableLogged = false
            reconcileTap()
        }
    }

    /// Tries again to create the tap when bindings exist but the Accessibility permission was
    /// missing; does nothing otherwise. Called when permissions are re-checked.
    func retryIfNeeded() {
        onMain { [self] in
            if !bindings.isEmpty, tap == nil { reconcileTap() }
        }
    }

    // MARK: - Pure helpers

    /// The modifier of a `flagsChanged` key code (left and right sides map to the same one).
    static func modifier(forKeyCode keyCode: Int64) -> HotkeyModifier? {
        switch keyCode {
        case 56, 60: return .shift
        case 59, 62: return .ctrl
        case 58, 61: return .alt
        case 55, 54: return .cmd
        case 63: return .fn
        default: return nil
        }
    }

    /// Whether the modifier of `keyCode` is down according to `flags`. The flag stays set while
    /// either side is down, so a modifier is up only when its flag clears (left and right sides
    /// are the same modifier).
    static func isDown(keyCode: Int64, flags: CGEventFlags) -> Bool {
        guard let m = modifier(forKeyCode: keyCode) else { return false }
        switch m {
        case .shift: return flags.contains(.maskShift)
        case .ctrl: return flags.contains(.maskControl)
        case .alt: return flags.contains(.maskAlternate)
        case .cmd: return flags.contains(.maskCommand)
        case .fn: return flags.contains(.maskSecondaryFn)
        }
    }

    // MARK: - Tap (main thread only)

    private func onMain(_ work: @escaping () -> Void) {
        DispatchQueue.main.async(execute: work)
    }

    private func reconcileTap() {
        if bindings.isEmpty {
            removeTap()
            return
        }
        if tap != nil { return }
        let mask: CGEventMask = (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.keyDown.rawValue)
        // `userInfo` is an unretained pointer to `self`: the tap is removed before `self` goes
        // away (`removeTap` in `deinit`), so the callback never sees a dangling pointer, and
        // the tap does not retain the monitor (no cycle).
        guard let port = CGEvent.tapCreate(
            tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
            eventsOfInterest: mask, callback: hotkeyTapCallback,
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            if !unavailableLogged {
                Log.warn("hotkeys unavailable: accessibility permission missing")
                unavailableLogged = true
            }
            return
        }
        let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
        tap = port
        source = src
        unavailableLogged = false
    }

    private func removeTap() {
        guard let port = tap else { return }
        CGEvent.tapEnable(tap: port, enable: false)
        if let src = source { CFRunLoopRemoveSource(CFRunLoopGetMain(), src, .commonModes) }
        CFMachPortInvalidate(port)
        tap = nil
        source = nil
    }

    fileprivate func handle(type: CGEventType, event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            // Held keys may have been missed: end any hold before listening again.
            emit(matcher.releaseAll())
            if let port = tap { CGEvent.tapEnable(tap: port, enable: true) }
        case .flagsChanged:
            let code = event.getIntegerValueField(.keyboardEventKeycode)
            guard let m = Self.modifier(forKeyCode: code) else { return }
            let input: KeyInput = Self.isDown(keyCode: code, flags: event.flags) ? .down(m) : .up(m)
            feed(input)
        case .keyDown:
            feed(.other)
        default:
            break
        }
    }

    private func feed(_ input: KeyInput) {
        emit(matcher.feed(input, atMs: DispatchTime.now().uptimeNanoseconds / 1_000_000))
    }

    private func emit(_ events: [(id: String, pressed: Bool)]) {
        for e in events {
            if e.pressed { Log.info("hotkey \(e.id) pressed") }
            send(.hotkey(id: e.id, pressed: e.pressed))
        }
    }
}

/// C callback of the tap. Always returns the event unchanged (listen-only).
private func hotkeyTapCallback(
    proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if let userInfo {
        Unmanaged<HotkeyMonitor>.fromOpaque(userInfo).takeUnretainedValue().handle(type: type, event: event)
    }
    return Unmanaged.passUnretained(event)
}
