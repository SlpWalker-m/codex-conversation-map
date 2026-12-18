import AppKit
import WebKit

let testing = CommandLine.arguments.contains("--check")
let base = Bundle.main.resourceURL!.appendingPathComponent("Map")
let homePage = base.appendingPathComponent("index.html")
let hostID = "com.openai.codex"

final class PipeBridge {
    private let queue = DispatchQueue(label: "local.conversation-map.rpc")
    private var process: Process?
    private var input: FileHandle?
    private var output: FileHandle?
    func start() throws {
        let p = Process(), stdin = Pipe(), stdout = Pipe()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        p.arguments = ["-I","-B","-u","-c","import sys,runpy; sys.path.insert(0,sys.argv[1]); runpy.run_path(sys.argv[1]+'/bridge.py',run_name='__main__')",base.path]
        p.currentDirectoryURL = base
        p.standardInput = stdin; p.standardOutput = stdout; p.standardError = FileHandle.nullDevice
        try p.run()
        process = p; input = stdin.fileHandleForWriting; output = stdout.fileHandleForReading
    }
    func request(_ body: Any, done: @escaping (Any?,String?) -> Void) {
        queue.async {
            do {
                if self.process?.isRunning != true { try self.start() }
                var data = try JSONSerialization.data(withJSONObject:body)
                data.append(10)
                try self.input!.write(contentsOf:data)
                var reply = Data()
                repeat {
                    let chunk = self.output!.availableData
                    if chunk.isEmpty { throw CocoaError(.fileReadUnknown) }
                    reply.append(chunk)
                } while reply.last != 10
                let result = try JSONSerialization.jsonObject(with: reply)
                DispatchQueue.main.async { done(result,nil) }
            } catch {
                self.process?.terminate(); self.process = nil
                DispatchQueue.main.async { done(nil,"无法读取地图服务，请刷新后重试。") }
            }
        }
    }
    func stop() {
        queue.async {
            try? self.input?.close()
            self.process = nil; self.input = nil; self.output = nil
        }
    }
}

final class PillButton: NSButton {
    var selected = false { didSet { needsDisplay = true; setAccessibilityValue(selected ? 1 : 0) } }
    var start: NSPoint?
    var origin = NSPoint.zero
    var moved = false
    var drag: ((NSPoint)->Void)?
    override var acceptsFirstResponder: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        start = NSEvent.mouseLocation; origin = window!.frame.origin; moved = false
    }
    override func mouseDragged(with event: NSEvent) {
        guard let s = start else {return}
        let point = NSEvent.mouseLocation
        let dx = point.x - s.x, dy = point.y - s.y
        if moved || abs(dx) + abs(dy) > 4 {
            moved = true; drag?(NSPoint(x:origin.x + dx, y:origin.y + dy))
        }
    }
    override func mouseUp(with event: NSEvent) {
        defer {start = nil}
        if !moved && start != nil && bounds.contains(convert(event.locationInWindow,from:nil)) {
            sendAction(action,to:target)
        }
    }
    override func draw(_ rect: NSRect) {
        let dark = effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        let ink = dark ? NSColor.white : NSColor(srgbRed:0.065,green:0.094,blue:0.15,alpha:1)
        if selected {
            ink.setFill()
            NSBezierPath(roundedRect: bounds,xRadius:bounds.height/2,yRadius:bounds.height/2).fill()
        }
        let style: [NSAttributedString.Key:Any] = [.font:NSFont.systemFont(ofSize:12, weight:selected ? .semibold : .medium),
            .foregroundColor:selected ? (dark ? NSColor.black : NSColor.white) : NSColor.labelColor]
        let size = title.size(withAttributes:style)
        title.draw(at: NSPoint(x:(bounds.width-size.width)/2,y:floor((bounds.height-size.height)/2)),withAttributes:style)
    }
}

final class Capsule: NSView {
    override func draw(_ rect: NSRect) {
        let dark = effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        let border = NSBezierPath(roundedRect:bounds.insetBy(dx:0.5,dy:0.5),xRadius:15,yRadius:15)
        (dark ? NSColor(white:0.155,alpha:1) : .white).setFill(); border.fill()
        NSColor(white:dark ? 1:0,alpha:0.16).setStroke(); border.stroke()
    }
}
final class FloatingPanel: NSPanel {
    var keyboard = false
    override var canBecomeKey: Bool { keyboard }
    override var canBecomeMain: Bool { false }
    init(size: NSSize, key: Bool) {
        super.init(contentRect:NSRect(origin:.zero,size:size),styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        keyboard = key
        isFloatingPanel = true; level = .floating
        isOpaque = false; backgroundColor = .clear; hasShadow = true
        isReleasedWhenClosed = false; hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.ignoresCycle,.transient]
        animationBehavior = .none
    }
}
final class Controller: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    let bridge = PipeBridge()
    let pill = FloatingPanel(size:NSSize(width:132,height:30),key:false)
    let chat = PillButton(frame:NSRect(x:3,y:3,width:49,height:24))
    let show = PillButton(frame:NSRect(x:52,y:3,width:77,height:24))
    var panel: FloatingPanel?
    var web: WKWebView?
    var frame = NSRect.zero
    var hostWindow = -1
    var timer: Timer?
    var opened = false
    var sidebarWidth: CGFloat = UserDefaults.standard.object(forKey:"sidebarWidth") as? Double ?? 293
    var lastCheck: TimeInterval = 0
    var dx = UserDefaults.standard.double(forKey:"offsetX")
    var dy = UserDefaults.standard.double(forKey:"offsetY")
    var lastHost: pid_t = -1
    func applicationDidFinishLaunching(_ notification: Notification) {
        let capsule = Capsule(frame:NSRect(origin:.zero,size:pill.frame.size))
        pill.title = "对话与会话地图"; pill.contentView = capsule
        pill.level = NSWindow.Level(rawValue:NSWindow.Level.floating.rawValue + 1)
        let menu = NSMenu()
        for (label,act) in [("恢复顶部居中",#selector(reset)),("退出会话地图",#selector(quit))] {
            menu.addItem(withTitle:label,action:act,keyEquivalent:"").target = self
        }
        for (b,label,action) in [(chat,"对话",#selector(closeMap)),(show,"会话地图",#selector(openMap))] {
            b.title = label; b.isBordered = false; b.target = self; b.action = action
            b.toolTip = label + " · 拖动可调整位置，右键可复位或退出"
            b.setAccessibilityLabel(label)
            b.menu = menu
            b.drag = { [weak self] point in
                guard let s = self else { return }
                s.dx = point.x + s.pill.frame.width/2 - s.frame.midX
                s.dy = s.frame.maxY - 37 - point.y
                s.position()
                UserDefaults.standard.set(s.dx,forKey:"offsetX")
                UserDefaults.standard.set(s.dy,forKey:"offsetY")
            }
            capsule.addSubview(b)
        }
        chat.selected = true
        NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self] event in
            if event.keyCode == 53, let s = self, s.opened {
                s.web?.evaluateJavaScript("void esc()") { _,error in if error != nil { s.closeMap() } }
                return nil
            }
            return event
        }
        if testing { check(); return }
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification,NSWorkspace.activeSpaceDidChangeNotification,NSWorkspace.didWakeNotification] {
            center.addObserver(self,selector:#selector(tick),name:name,object:nil)
        }
        let t = Timer(timeInterval:0.24,repeats:true) { [weak self] _ in self?.tick() }
        t.tolerance = 0.05; RunLoop.main.add(t,forMode:.common); timer = t
        tick()
        if CommandLine.arguments.contains("--probe") {
            DispatchQueue.main.asyncAfter(deadline:.now() + 1.5) { [self] in
                let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == hostID
                if let host = NSRunningApplication.runningApplications(withBundleIdentifier:hostID).first {
                    if let (bounds,_) = hostBounds(host.processIdentifier) {
                        frame = bounds; position()
                        print("visible host bounds available:",bounds.width,bounds.height)
                    } else { print("host currently has no visible main window") }
                } else { print("host not running") }
                print("host foreground:",front,"attached:",hostWindow != -1,"pill visible:",pill.isVisible,"centered:",abs(pill.frame.midX - frame.midX) <= 1,"top gap:",frame.maxY - pill.frame.maxY)
                exit((front && pill.isVisible) || (!front && !pill.isVisible) ? 0 : 9)
            }
        }
    }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func reset() {
        dx = 0; dy = 0
        for key in ["offsetX","offsetY"] { UserDefaults.standard.removeObject(forKey:key) }
        position()
    }
    func applicationWillTerminate(_ notification: Notification) { bridge.stop() }
    // Geometry only. No screen capture, accessibility access or keyboard simulation.
    func hostBounds(_ pid: pid_t) -> (NSRect,Int)? {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]],
              let height = NSScreen.screens.first?.frame.height else { return nil }
        for row in rows {
            guard row[kCGWindowOwnerPID as String] as? Int == Int(pid),
                row[kCGWindowLayer as String] as? Int == 0,
                let id = row[kCGWindowNumber as String] as? Int,
                let b = row[kCGWindowBounds as String] as? [String:CGFloat],
                let x = b["X"], let y = b["Y"], let w = b["Width"],let h = b["Height"],
                w >= 490, h >= 310 else { continue }
            return (NSRect(x:x,y:height-y-h,width:w,height:h),id)
        }
        return nil
    }
    @objc func tick() {
        let front = NSWorkspace.shared.frontmostApplication
        guard front?.bundleIdentifier == hostID, let pid = front?.processIdentifier, let (rect,id) = hostBounds(pid) else {
            if pill.isVisible { pill.orderOut(nil) }
            if opened { closeMap() }
            if lastHost != -1 && NSRunningApplication(processIdentifier:lastHost) == nil {
                closeMap(); web = nil; panel = nil; bridge.stop(); lastHost = -1
            }
            return
        }
        if id != hostWindow { closeMap(); hostWindow = id }
        lastHost = pid
        if rect != frame || !pill.isVisible { frame = rect; position() }
        if opened && panel?.isVisible == false { panel?.orderFrontRegardless() }
        if opened && ProcessInfo.processInfo.systemUptime - lastCheck >= 0.20 {
            lastCheck = ProcessInfo.processInfo.systemUptime
            web?.evaluateJavaScript("if (typeof checkConversation === 'function') void checkConversation()")
        }
        if !pill.isVisible { pill.orderFrontRegardless() }
    }
    func position() {
        let x = max(frame.minX+8,min(frame.midX - 66 + dx,frame.maxX-140))
        let y = max(frame.minY+6,min(frame.maxY-37-dy,frame.maxY-32))
        pill.setFrameOrigin(NSPoint(x:x.rounded(),y:y.rounded()))
        // Leave the native sidebar and its divider outside the panel's hit region.
        let inset = min(sidebarWidth.rounded(.up) + 1, frame.width - 120)
        panel?.setFrame(NSRect(x:frame.minX+inset,y:frame.minY+1,
                               width:frame.width-inset-1,height:frame.height-46),display:true)
    }
    @objc func closeMap() {
        if opened && !testing { web?.evaluateJavaScript("void persist()") }
        opened = false; chat.selected = true; show.selected = false
        panel?.orderOut(nil)
    }
    @objc func openMap() {
        if opened { web?.evaluateJavaScript("void activateMap()"); return }
        opened = true; chat.selected = false; show.selected = true
        if web == nil {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.userContentController.addScriptMessageHandler(self,contentWorld:.page,name:"map")
            let w = WKWebView(frame:.zero,configuration:config)
            let p = FloatingPanel(size:NSSize(width:900,height:600),key:true)
            p.title = "项目会话地图"; p.contentView = w; p.hasShadow = false
            w.wantsLayer = true; w.layer?.cornerRadius = 12; w.layer?.masksToBounds = true
            w.layer?.maskedCorners = [.layerMaxXMinYCorner, .layerMaxXMaxYCorner]
            w.navigationDelegate = self
            panel = p; web = w; position()
            w.loadFileURL(homePage,allowingReadAccessTo:base)
        } else {
            web?.evaluateJavaScript("void activateMap()")
        }
        if !testing { panel?.makeKeyAndOrderFront(nil); pill.orderFrontRegardless() }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        decisionHandler(action.request.url?.standardizedFileURL == homePage.standardizedFileURL ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    func userContentController(_ c: WKUserContentController,didReceive message: WKScriptMessage,replyHandler:@escaping (Any?,String?)->Void) {
        guard message.frameInfo.isMainFrame, message.webView === web, let body = message.body as? [String:Any],let route = body["route"] as? String else { replyHandler(nil,"无效请求"); return }
        if route == "copy", !testing, let args = body["body"] as? [String:Any], let text = args["text"] as? String {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text,forType:.string)
            replyHandler(["result":true],nil); return
        }
        if route == "close" { closeMap(); replyHandler(["result":true],nil); return }
        if testing && route != "resolve" && route != "/api/graph" { replyHandler(nil,"只读验证"); return }
        bridge.request(body) { [weak self] data, error in
            if let self = self, (route == "current" || route == "resolve"),
               let reply = data as? [String:Any], let result = reply["result"] as? [String:Any],
               let width = result["sidebarWidth"] as? Double, (140...960).contains(width),
               self.sidebarWidth != width {
                self.sidebarWidth = width
                UserDefaults.standard.set(width, forKey:"sidebarWidth")
                self.position()
            }
            replyHandler(data,error)
        }
    }
    func check() {
        dx = 0; dy = 0
        frame = NSRect(x:0,y:0,width:1280,height:800); position()
        guard pill.frame.midX == frame.midX, chat.selected else { exit(2) }
        func snapshot(_ name:String) {
            guard let view = pill.contentView, let rep = view.bitmapImageRepForCachingDisplay(in:view.bounds) else {return}
            view.cacheDisplay(in:view.bounds,to:rep)
            try? rep.representation(using:.png,properties:[:])?.write(to:URL(fileURLWithPath:name))
        }
        snapshot("chat.png")
        show.performClick(nil)
        snapshot("map.png")
        guard opened,show.selected else { exit(3) }
        var attempts = 0
        timer = Timer.scheduledTimer(withTimeInterval:0.3,repeats:true) { [self] _ in
            attempts += 1
            if attempts > 60 { print("timeout"); exit(4) }
            web?.evaluateJavaScript("typeof state !== 'undefined' && !!state.current && !!document.querySelector('.card.selected') && state.selected?.thread === state.current && document.querySelectorAll('.card').length > 0") { result,error in
                if result as? Bool == true {
                    self.chat.performClick(nil)
                    guard !self.opened && self.chat.selected else { exit(5) }
                    print("PASS: center, map click, WebKit, active thread, cards, chat click")
                    exit(0)
                }
            }
        }
    }
}
let app = NSApplication.shared
let controller = Controller()
app.setActivationPolicy(.accessory)
app.delegate = controller
app.run()
