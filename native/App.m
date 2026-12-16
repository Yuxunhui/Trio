#import "Clipboard.h"
#import "Paste.h"
#include <unistd.h>
#import <WebKit/WebKit.h>
#import <Carbon/Carbon.h>
#import <ApplicationServices/ApplicationServices.h>

extern char *trio_request(const char *);
extern void trio_free(char *);
typedef void (^Reply)(id, NSString *);
static NSString *const tabs[] = {@"json", @"diff", @"clip", @"home"};
#import "Shortcuts.h"

@interface ToolWindow : NSWindow
@property BOOL inEditor;
@end
@implementation ToolWindow
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
- (void)sendEvent:(NSEvent *)event {
    NSPoint p = event.locationInWindow;
    if (event.type == NSEventTypeLeftMouseDown && self.inEditor &&
        p.y > self.frame.size.height - 56 && p.x > 230 && p.x < self.frame.size.width - 116) {
        [self performWindowDragWithEvent:event];
        return;
    }
    [super sendEvent:event];
}
@end

static NSDictionary *core(NSDictionary *req) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:req options:0 error:nil];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!text) return failure(@"输入编码错误");
    char *result = trio_request(text.UTF8String);
    NSData *bytes = [NSData dataWithBytesNoCopy:result length:strlen(result) freeWhenDone:NO];
    NSDictionary *response = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
    trio_free(result);
    return response ?: failure(@"未知响应");
}

@interface Trio : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply>
@property ToolWindow *window;
@property Shortcuts *shortcuts;
@property BOOL pinned;
@property NSMutableArray<NSMenuItem *> *toolItems;
@property NSSize editorSize;
@property BOOL dismissOnBlur;
@property NSUInteger presentation;
@property NSArray *recent;
@property WKWebView *view;
@property NSStatusItem *status;
@property NSMenu *statusMenu;
@property BOOL menuTracking;
@property BOOL restarting;
@property NSTimeInterval menuClosedAt;
@property NSPasteboard *board;
@property NSRunningApplication *target;
@property NSString *html, *testDir, *pending, *clipError;
@property NSString *testNavigationURL;
@property BOOL testPostAccess, testAXAccess;

@property NSUserDefaults *prefs;
@property dispatch_queue_t historyQueue, engineQueue;
@property NSInteger changeCount;
@property BOOL recording, disk, ready;
@property NSDictionary *policy;
- (void)show:(NSString *)tab;
- (void)poll;
- (void)invokeShortcut:(NSInteger)i;
@end

static OSStatus handleHotKey(EventHandlerCallRef caller, EventRef event, void *ctx) {
    EventHotKeyID key;
    if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof(key), NULL, &key) == noErr
        && key.signature == 'Trio' && key.id < 4) {
        [(__bridge Trio *)ctx invokeShortcut:key.id];
        return noErr;
    }
    return eventNotHandledErr;
}

@implementation Trio

- (void)finishCapture:(NSInteger)code mods:(int)m {
    NSInteger i=self.shortcuts.capture;
    if(i<0) return;
    self.shortcuts.capture=-1;
    NSString *script=[NSString stringWithFormat:@"void window.Prefs.capture({index:%ld,code:%ld,mods:%d})",
                      (long)i,(long)code,m];
    [self.view evaluateJavaScript:script completionHandler:^(id unused, NSError *error) {
        if (error && self.testDir.length) NSLog(@"Shortcut capture: %@",error);
    }];
}
- (void)invokeShortcut:(NSInteger)i {
    if (self.shortcuts.capture>=0 && NSApp.active) {
        NSDictionary *entry=self.shortcuts.entries[i];
        [self finishCapture:[entry[@"code"] integerValue] mods:[entry[@"mods"] intValue]];
    } else [self show:tabs[i]];
}
- (void)updateMenu {
    for(NSMenuItem *item in self.toolItems) {
        NSDictionary *binding=self.shortcuts.entries[item.tag];
        NSString *label=[binding[@"active"] boolValue]?binding[@"label"]:
            ([binding[@"code"] intValue]<0?@"":@"未注册");
        item.title=label.length?[NSString stringWithFormat:@"%@      %@",toolLabels[item.tag],label]:toolLabels[item.tag];
    }
}
- (void)settings:(id)sender { [self show:@"settings"]; }
- (void)navigationSettings:(id)sender { [self show:@"navigation"]; }
- (void)clipboardSettings:(id)sender { [self show:@"clipboard"]; }
- (void)about:(id)sender { [self show:@"about"]; }
- (void)togglePanel:(id)sender {
    if (self.window.visible) [self hidePanel:nil]; else [self show:@"home"];
}

- (NSDictionary *)requestRestart {
    if (self.testDir.length) return @{@"ok":@YES, @"test":@YES, @"restarted":@NO};
    if (self.restarting) return failure(@"正在处理重启请求");
    self.restarting = YES;
    BOOL dismiss = self.dismissOnBlur;
    BOOL hidden = NSApp.hidden;
    NSRunningApplication *previous = NSWorkspace.sharedWorkspace.frontmostApplication;
    self.dismissOnBlur = NO;
    [NSApp activateIgnoringOtherApps:YES];
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"重启 Trio？";
    alert.informativeText = @"未保存的 JSON 和文本对比内容将丢失。已有的剪贴板历史和设置会保留。重启后将打开自动粘贴设置。";
    [alert addButtonWithTitle:@"取消"];
    [alert addButtonWithTitle:@"重启 Trio"];
    alert.window.level = NSModalPanelWindowLevel;
    BOOL confirmed = [alert runModal] == NSAlertSecondButtonReturn;
    if (confirmed) {
        NSBundle *bundle = NSBundle.mainBundle;
        NSTask *helper = [NSTask new];
        helper.executableURL = bundle.executableURL;
        helper.arguments = @[@"--trio-relaunch-helper", @(getpid()).stringValue];
        if ([bundle.bundleURL.pathExtension.lowercaseString isEqual:@"app"] &&
            [helper launchAndReturnError:nil]) {
            dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
            return @{@"ok":@YES, @"restarted":@YES};
        }
        NSAlert *error = [NSAlert new];
        error.messageText = @"无法重启 Trio，当前窗口已保留";
        error.informativeText = @"请确认应用仍在原位置，或保存编辑内容后手动退出并重新打开 Trio。";
        [error runModal];
    }
    self.dismissOnBlur = dismiss;
    self.restarting = NO;
    if (hidden) [NSApp hide:nil];
    else if (previous && ![previous isEqual:NSRunningApplication.currentApplication] && NSApp.active)
        [previous activateWithOptions:0];
    return confirmed ? failure(@"无法重启 Trio") : @{@"ok":@YES, @"restarted":@NO};
}
- (void)restartTrio:(id)sender {
    // Let the status menu finish tracking before presenting the alert.
    dispatch_async(dispatch_get_main_queue(), ^{ [self requestRestart]; });
}

- (void)toggleStatusMenu:(NSButton *)button {
    if (self.menuTracking) {
        [self.statusMenu cancelTracking];
        return;
    }
    // A click outside a tracking menu can be replayed to the status button
    // after dismissal. Ignore that exact press, never the next fresh click.
    NSEvent *event=NSApp.currentEvent;
    if ((event.type==NSEventTypeLeftMouseDown || event.type==NSEventTypeRightMouseDown) &&
        event.timestamp>0 && event.timestamp<=self.menuClosedAt) return;
    self.menuTracking=YES;
    [button highlight:YES];
    CGFloat edge=button.flipped?NSMaxY(button.bounds)+3:NSMinY(button.bounds)-3;
    [self.statusMenu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0,edge) inView:button];
    self.menuClosedAt=NSProcessInfo.processInfo.systemUptime;
    self.menuTracking=NO;
    [button highlight:NO];
}

- (void)setupMenus {
    NSMenu *main = [NSMenu new];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"Trio"];
    [appMenu addItemWithTitle:@"关于 Trio" action:@selector(about:) keyEquivalent:@""].target=self;
    [appMenu addItemWithTitle:@"设置…" action:@selector(settings:) keyEquivalent:@","].target=self;
    [appMenu addItem:NSMenuItem.separatorItem];
    [appMenu addItemWithTitle:@"隐藏 Trio" action:@selector(hide:) keyEquivalent:@"h"];
    [appMenu addItemWithTitle:@"关闭窗口" action:@selector(hidePanel:) keyEquivalent:@"w"].target = self;
    [appMenu addItemWithTitle:@"重启 Trio…" action:@selector(restartTrio:) keyEquivalent:@""].target=self;
    [appMenu addItemWithTitle:@"退出 Trio" action:@selector(terminate:) keyEquivalent:@"q"];
    [main addItemWithTitle:@"Trio" action:nil keyEquivalent:@""].submenu = appMenu;
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"编辑"];
    NSArray *actions = @[@"undo:", @"redo:", @"cut:", @"copy:", @"paste:", @"selectAll:"];
    NSArray *titles = @[@"撤销", @"重做", @"剪切", @"复制", @"粘贴", @"全选"];
    NSArray *keys = @[@"z",@"Z",@"x",@"c",@"v",@"a"];
    for (NSUInteger i=0; i<actions.count; i++)
        [edit addItemWithTitle:titles[i] action:NSSelectorFromString(actions[i]) keyEquivalent:keys[i]];
    [main addItemWithTitle:@"编辑" action:nil keyEquivalent:@""].submenu = edit;
    NSApp.mainMenu = main;
    self.shortcuts=[[Shortcuts alloc] initWithPreferences:self.prefs testing:self.testDir.length!=0];
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Trio"];
    [menu addItemWithTitle:@"关于 Trio" action:@selector(about:) keyEquivalent:@""].target=self;
    [menu addItemWithTitle:@"设置…" action:@selector(settings:) keyEquivalent:@","].target=self;
    [menu addItemWithTitle:@"快速导航…" action:@selector(navigationSettings:) keyEquivalent:@""].target=self;
    [menu addItemWithTitle:@"剪贴板保留期限…" action:@selector(clipboardSettings:) keyEquivalent:@""].target=self;
    [menu addItem:NSMenuItem.separatorItem];
    self.toolItems=[NSMutableArray array];
    for (NSNumber *index in @[@3,@0,@1,@2]) {
        NSMenuItem *item = [menu addItemWithTitle:@"" action:@selector(openTool:) keyEquivalent:@""];
        item.target = self;
        item.tag = index.integerValue;
        [self.toolItems addObject:item];
    }
    [self updateMenu];
    [menu addItem:NSMenuItem.separatorItem];
    [menu addItemWithTitle:@"显示 / 隐藏" action:@selector(togglePanel:) keyEquivalent:@""].target=self;
    [menu addItemWithTitle:@"重启 Trio…" action:@selector(restartTrio:) keyEquivalent:@""].target=self;
    [menu addItemWithTitle:@"退出 Trio" action:@selector(terminate:) keyEquivalent:@"q"];
    self.statusMenu=menu;
    if (self.testDir.length) return;
    self.status = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
    NSStatusBarButton *button=self.status.button;
    button.image = [NSImage imageWithSystemSymbolName:@"square.3.layers.3d" accessibilityDescription:@"Trio"];
    button.toolTip = @"Trio";
    button.target=self;
    button.action=@selector(toggleStatusMenu:);
    [button sendActionOn:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown];
    EventTypeSpec spec = {kEventClassKeyboard, kEventHotKeyPressed};
    InstallApplicationEventHandler(handleHotKey, 1, &spec, (__bridge void *)self, NULL);
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *e) {
        if (self.shortcuts.capture>=0) {
            if (!e.isARepeat) [self finishCapture:e.keyCode==kVK_Escape?-3:e.keyCode mods:keyMods(e)];
            return nil;
        }
        NSInteger i=[self.shortcuts match:e];
        if (i<0) return e;
        if (!e.isARepeat) [self invokeShortcut:i];
        return nil;
    }];
}

- (void)openTool:(NSMenuItem *)sender { [self show:tabs[sender.tag]]; }
- (void)orderPanelOut {
    ++self.presentation;
    self.pending = nil;
    [self.window orderOut:nil];
}
- (void)hidePanel:(id)sender {
    [self orderPanelOut];
    [NSApp hide:nil];
}
- (BOOL)windowShouldClose:(NSWindow *)sender { [self hidePanel:nil]; return NO; }
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)flag {
    [self show:@"home"]; return YES;
}

- (void)rememberTarget {
    NSRunningApplication *other = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (other && other.processIdentifier != NSProcessInfo.processInfo.processIdentifier) self.target = other;
}
- (void)dismissTransientPanel {
    if (self.dismissOnBlur && self.window.visible) [self orderPanelOut];
}
- (void)windowDidResignKey:(NSNotification *)note {
    if (self.testDir.length || !self.dismissOnBlur || self.menuTracking) return;
    // Let AppKit finish transferring focus before deciding whether to dismiss.
    NSUInteger ticket = self.presentation;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (ticket == self.presentation && !self.window.isKeyWindow && !self.menuTracking && !self.window.attachedSheet)
            [self dismissTransientPanel];
    });
}
- (void)applicationDidResignActive:(NSNotification *)note {
    self.target = nil;
    [self finishCapture:-3 mods:0];
    if (!self.testDir.length) [self dismissTransientPanel];
}
- (void)resizePanel:(NSString *)name {
    BOOL compact = [name isEqual:@"home"];
    BOOL clip = [name isEqual:@"clip"];
    BOOL prefs = [@[@"preferences",@"settings",@"about"] containsObject:name];
    NSRect old = self.window.frame;
    if (self.window.inEditor) self.editorSize = old.size;
    self.window.inEditor = !compact && !clip && !prefs;
    self.dismissOnBlur = compact || clip;
    NSRect screen = (self.window.screen ?: NSScreen.mainScreen).visibleFrame;
    NSSize next = compact ? NSMakeSize(800,176) : (clip ? NSMakeSize(577,449) : self.editorSize);
    if (prefs) next=NSMakeSize(620,520);
    next.width=MIN(next.width,screen.size.width);
    next.height=MIN(next.height,screen.size.height);
    CGFloat x=MIN(MAX(NSMidX(old)-next.width/2,NSMinX(screen)),NSMaxX(screen)-next.width);
    CGFloat y=MIN(MAX(NSMaxY(old)-next.height,NSMinY(screen)),NSMaxY(screen)-next.height);
    self.window.minSize=NSMakeSize(1,1);
    self.window.maxSize=NSMakeSize(10000,10000);
    [self.window setFrame:NSMakeRect(round(x),round(y),next.width,next.height) display:YES];
    self.window.minSize=(compact||prefs)?next:(clip?NSMakeSize(520,360):NSMakeSize(760,420));
    if (compact) self.window.maxSize=next;
    self.window.level = self.dismissOnBlur || (self.window.inEditor && self.pinned) ? NSFloatingWindowLevel : NSNormalWindowLevel;
    [self.window invalidateShadow];
}
- (void)show:(NSString *)tab {
    // During startup, only the last requested page should ever be shown.
    if (!self.ready) { self.pending = tab; return; }
    [self rememberTarget];
    if ([tab isEqual:@"clip"]) [self poll];
    NSUInteger ticket = ++self.presentation;
    // AppKit can reuse the last frame while WebKit is still switching pages.
    BOOL staging = !self.window.visible || NSApp.hidden || self.window.alphaValue < 1;
    if (staging) self.window.alphaValue = 0;
    // The web view sizes the preferences overlay asynchronously.
    if ([@[@"settings",@"about",@"clipboard",@"navigation",@"pasteSetup"] containsObject:tab]) self.dismissOnBlur = NO;
    else [self resizePanel:tab];
    if (!self.testDir.length) [NSApp activateIgnoringOtherApps:YES];
    [self.window makeKeyAndOrderFront:nil];
    [self.window makeFirstResponder:self.view];
    void (^reveal)(void) = ^{
        if (ticket == self.presentation && self.window.visible && self.window.alphaValue < 1)
            self.window.alphaValue = 1;
    };
    [self.view callAsyncJavaScript:@"await window.trioShow(tab, staging)"
        arguments:@{@"tab":tab,@"staging":@(staging)} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) {
            if (staging) reveal();
        }];
    // A throttled web process must not leave an invisible key window indefinitely.
    if (staging) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 350*NSEC_PER_MSEC),dispatch_get_main_queue(),reveal);
}
- (void)notifyPage {
    if (self.ready && self.window.isVisible)
        [self.view evaluateJavaScript:@"window.trioChanged()" completionHandler:nil];
}

- (NSString *)supportDirectory {
    NSURL *folder = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                         inDomains:NSUserDomainMask].firstObject;
    if (self.testDir.length) folder = [NSURL fileURLWithPath:self.testDir];
    return [folder.path stringByAppendingPathComponent:@"Trio"] ?: @"";
}
- (NSDictionary *)databaseRequest {
    return @{@"cmd":@"internal.open", @"path":[self supportDirectory]};
}
- (void)purgeExpired {
    if (!self.disk) return;
    dispatch_async(self.historyQueue, ^{
        NSDictionary *result=core(@{@"cmd":@"internal.purge"});
        if (result[@"error"] || [result[@"removed"] integerValue]>0) dispatch_async(dispatch_get_main_queue(), ^{
            if (result[@"error"]) self.clipError=result[@"error"];
            [self notifyPage];
        });
    });
}
// Check the permission used to send the key. AX alone is not a delivery receipt.
- (BOOL)canPostPaste {
    return self.testDir.length ? self.testPostAccess : CGPreflightPostEventAccess();
}
- (NSDictionary *)pasteStatus {
    NSString *path = self.testDir.length ? @"/Applications/Trio.app" :
        NSBundle.mainBundle.bundlePath.stringByAbbreviatingWithTildeInPath;
    return @{@"ok":@YES, @"trusted":@([self canPostPaste]),
             @"accessibility":@(self.testDir.length ? self.testAXAccess : AXIsProcessTrusted()),
             @"appPath":path ?: @""};
}
- (NSDictionary *)state {
    return @{@"ok":@YES, @"recording":@(self.recording), @"disk":@(self.disk),
             @"textDays":self.policy[@"textDays"] ?: @0, @"imageDays":self.policy[@"imageDays"] ?: @0,
             @"fileDays":self.policy[@"fileDays"] ?: @0, @"fileRetention":self.policy[@"fileRetention"] ?: @1,
             @"textRetention":self.policy[@"textRetention"] ?: @30, @"imageRetention":self.policy[@"imageRetention"] ?: @30,
             @"hotkeys":[self.shortcuts.entries copy], @"recent":self.recent ?: @[],
             @"pinned":@(self.pinned), @"floating":@(self.window.level==NSFloatingWindowLevel), @"trusted":@([self canPostPaste]),
             @"error":self.clipError ?: @"", @"test":@(self.testDir.length != 0)};
}
- (void)poll {
    if (!self.recording) return;
    NSInteger change = self.board.changeCount;
    if (self.changeCount == change) return;
    self.changeCount = change;
    NSRunningApplication *source = self.testDir.length ? NSRunningApplication.currentApplication :
        NSWorkspace.sharedWorkspace.frontmostApplication;
    NSDictionary *req = capture(self.board, source, self.policy);
    if (!req || self.board.changeCount != change) return;
    if (req[@"error"]) { self.clipError = req[@"error"]; [self notifyPage]; return; }
    dispatch_async(self.historyQueue, ^{
        NSDictionary *answer = core(req);
        dispatch_async(dispatch_get_main_queue(), ^{
            self.clipError = answer[@"error"];
            [self notifyPage];
        });
    });
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.engineQueue = dispatch_queue_create("local.trio.engine",DISPATCH_QUEUE_SERIAL);
    self.historyQueue = dispatch_queue_create("local.trio.history",DISPATCH_QUEUE_SERIAL);
    self.prefs = self.testDir.length ? nil : NSUserDefaults.standardUserDefaults;
    self.recent = [self.prefs stringArrayForKey:@"recent"];
    self.board = self.testDir.length ? NSPasteboard.pasteboardWithUniqueName : NSPasteboard.generalPasteboard;
    self.recording = [self.prefs boolForKey:@"record"];
    if (self.recording) self.changeCount = self.board.changeCount;
    self.policy=core([self databaseRequest]);
    self.disk=[self.policy[@"ok"] boolValue];
    if (!self.disk) {
        self.clipError=self.policy[@"error"];
        self.recording=NO;
    }
    [self setupMenus];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [config.userContentController addScriptMessageHandlerWithReply:self contentWorld:WKContentWorld.pageWorld name:@"trio"];
    NSRect frame = NSMakeRect(0,0,800,600);
    self.editorSize = frame.size;
    self.window = [[ToolWindow alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskResizable backing:NSBackingStoreBuffered defer:NO];
    self.window.opaque = NO;
    self.window.animationBehavior = NSWindowAnimationBehaviorNone;
    self.window.backgroundColor = NSColor.clearColor;
    self.window.hasShadow = YES;
    self.window.titlebarAppearsTransparent = YES;
    self.window.titleVisibility = NSWindowTitleHidden;
    self.window.title = @"Trio";
    self.window.delegate = self;
    self.window.releasedWhenClosed = NO;
    self.window.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
    [self.window center];
    self.view = [[WKWebView alloc] initWithFrame:frame configuration:config];
    self.view.wantsLayer = YES;
    self.view.layer.cornerRadius = 11;
    self.view.layer.masksToBounds = YES;
    self.view.underPageBackgroundColor = NSColor.clearColor;
    self.view.navigationDelegate = self;
    self.window.contentView = self.view;
    [self.view loadHTMLString:self.html baseURL:nil];
    // Login starts the menu and shortcuts without raising a window.
    if (!self.testDir.length && [NSProcessInfo.processInfo.arguments containsObject:@"--paste-setup"])
        [self show:@"pasteSetup"];
    else if (self.testDir.length || ![NSProcessInfo.processInfo.arguments containsObject:@"--background"])
        [self show:@"home"];
    [NSTimer scheduledTimerWithTimeInterval:60 repeats:YES block:^(NSTimer *t) { [self purgeExpired]; }];
    [NSTimer scheduledTimerWithTimeInterval:0.4 repeats:YES block:^(NSTimer *t) { [self poll]; }];
    if (self.testDir.length) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30*NSEC_PER_SEC),dispatch_get_main_queue(),^{
            fprintf(stderr,"Trio smoke timeout\n"); exit(2);
        });
    }
}

- (void)applicationWillTerminate:(NSNotification *)note {
    dispatch_sync(self.historyQueue, ^{});
    if (self.testDir.length) [self.board releaseGlobally];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    handler([action.request.URL.absoluteString isEqual:@"about:blank"] && action.navigationType == WKNavigationTypeOther
        ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    ++self.presentation;
    self.ready = NO;
    if (self.window.visible) self.window.alphaValue = 1;
    [web loadHTMLString:self.html baseURL:nil];
}

// A hidden WebKit toast is invisible. Give a short, non-activating hint if
// macOS couldn't restore the destination before the deadline.
- (void)showCopyHint {
    self.status.length = NSVariableStatusItemLength;
    self.status.button.imagePosition = NSImageLeft;
    self.status.button.title = @" 已复制，按 ⌘V 粘贴";
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(clearCopyHint) object:nil];
    [self performSelector:@selector(clearCopyHint) withObject:nil afterDelay:3];
}
- (void)clearCopyHint {
    self.status.button.title = @"";
    self.status.button.imagePosition = NSImageOnly;
    self.status.length = NSSquareStatusItemLength;
}

- (void)waitForPasteTarget:(NSRunningApplication *)target ticket:(NSUInteger)ticket
                    change:(NSInteger)expected deadline:(NSTimeInterval)deadline
                    stable:(BOOL)stable reply:(Reply)reply {
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    BOOL current = ticket == self.presentation && !self.window.visible && self.board.changeCount == expected;
    BOOL ready = [front isEqual:target] && target.active;
    BOOL switched = front && ![front isEqual:target] && ![front isEqual:NSRunningApplication.currentApplication];
    BOOL expired = NSProcessInfo.processInfo.systemUptime >= deadline;
    PasteAction action = pasteAction(current && !target.terminated, ready, switched, stable, expired);
    if (action == PasteWait) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 25*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
            [self waitForPasteTarget:target ticket:ticket change:expected deadline:deadline stable:ready reply:reply];
        });
        return;
    }
    BOOL posted = NO;
    if (action == PasteSend && !self.testDir.length && [self canPostPaste]) {
        CGEventRef down = CGEventCreateKeyboardEvent(NULL,kVK_ANSI_V,true);
        CGEventRef up = CGEventCreateKeyboardEvent(NULL,kVK_ANSI_V,false);
        if (down && up && self.board.changeCount == expected && target.active &&
            [NSWorkspace.sharedWorkspace.frontmostApplication isEqual:target]) {
            CGEventSetFlags(down,kCGEventFlagMaskCommand);
            CGEventSetFlags(up,kCGEventFlagMaskCommand);
            CGEventPostToPid(target.processIdentifier,down);
            CGEventPostToPid(target.processIdentifier,up);
            posted = YES;
        }
        if (down) CFRelease(down);
        if (up) CFRelease(up);
    }
    if (!posted && current && self.board.changeCount == expected) [self showCopyHint];
    reply(@{@"ok":@YES,@"result":posted ? @"posted" : @"cancelled"},nil);
}

- (void)useItem:(NSDictionary *)item urls:(NSArray<NSURL *> *)urls paste:(BOOL)paste reply:(Reply)reply {
    BOOL written;
    if ([item[@"kind"] isEqual:@"files"]) {
        if (!urls.count) {
            reply(failure(@"部分文件已移动、删除或无法访问，剪贴板未更改"),nil);
            return;
        }
        [self.board clearContents];
        written = [self.board writeObjects:urls];
    } else {
        written = writeClip(self.board,item);
    }
    if (!written) { reply(failure(@"无法写入剪贴板"),nil); return; }
    self.changeCount = self.board.changeCount;
    dispatch_async(self.historyQueue, ^{
        NSDictionary *result=core(@{@"cmd":@"internal.used",@"id":item[@"id"]});
        if (result[@"error"]) dispatch_async(dispatch_get_main_queue(), ^{
            self.clipError=result[@"error"];
            [self notifyPage];
        });
    });
    if (!paste) { reply(@{@"ok":@YES,@"result":@"copied"},nil); return; }
    // The isolated harness exercises the actual untrusted path, never real key events.
    if (self.testDir.length || ![self canPostPaste]) {
        reply(@{@"ok":@YES,@"result":@"permission"},nil);
        return;
    }
    NSRunningApplication *target = self.target;
    if (!NSApp.active || !target || target.terminated) {
        reply(@{@"ok":@YES,@"result":@"noTarget"},nil);
        return;
    }
    NSInteger expected = self.changeCount;
    [self hidePanel:nil];
    // hide: can itself restore focus. Never pull focus away from a third app.
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!front || [front isEqual:NSRunningApplication.currentApplication]) [target activateWithOptions:0];
    [self waitForPasteTarget:target ticket:self.presentation change:expected
                    deadline:NSProcessInfo.processInfo.systemUptime + 0.8 stable:NO reply:reply];
}

// Only a saved keyword can open a browser. The view cannot choose a file path
// or pass an arbitrary URL to the system's application launcher.
- (void)navigationRequest:(NSDictionary *)req reply:(Reply)reply {
    NSDictionary *actions = @{@"navigation.list":@"list", @"navigation.save":@"save",
                              @"navigation.delete":@"delete", @"navigation.open":@"resolve"};
    NSString *action = actions[req[@"cmd"]];
    NSString *dir = [self supportDirectory];
    if (!action || !dir.length) { reply(failure(@"无法访问快速导航"),nil); return; }
    NSMutableDictionary *request = [req mutableCopy];
    request[@"cmd"] = [@"internal.navigation." stringByAppendingString:action];
    request[@"dir"] = dir;
    NSUInteger ticket = self.presentation;
    dispatch_async(self.engineQueue, ^{
        NSDictionary *result = core(request);
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![action isEqual:@"resolve"] || ![result[@"ok"] boolValue]) {
                reply(result,nil); return;
            }
            NSURLComponents *parts = [NSURLComponents componentsWithString:result[@"url"]];
            NSURL *url = parts.URL;
            if (!url || ![@[@"http",@"https"] containsObject:url.scheme.lowercaseString] ||
                !url.host.length || parts.user || parts.password) {
                reply(failure(@"网址无效，请检查快速导航设置"),nil); return;
            }
            if (self.testDir.length) {
                self.testNavigationURL = url.absoluteString;
                reply(@{@"ok":@YES},nil); return;
            }
            if (ticket != self.presentation || !self.window.keyWindow || !self.dismissOnBlur) {
                reply(failure(@"选框已关闭，未打开网页"),nil); return;
            }
            if (![NSWorkspace.sharedWorkspace openURL:url]) {
                reply(failure(@"无法打开网页，请检查默认浏览器"),nil); return;
            }
            [self hidePanel:nil];
            reply(@{@"ok":@YES},nil);
        });
    });
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
                replyHandler:(Reply)reply {
    if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSDictionary.class]) {
        reply(nil,@"无效消息"); return;
    }
    NSDictionary *req = message.body;
    NSString *cmd = req[@"cmd"];
    if (![cmd isKindOfClass:NSString.class]) { reply(nil,@"无效操作"); return; }
    NSDictionary *ok = @{@"ok":@YES};
    if ([cmd isEqual:@"ready"]) {
        self.ready = YES;
        NSString *pending = self.pending;
        self.pending = nil;
        if (pending) [self show:pending];
        reply(ok,nil);
    } else if ([cmd isEqual:@"state"]) reply([self state],nil);
    else if ([cmd hasPrefix:@"navigation."]) [self navigationRequest:req reply:reply];
    else if ([cmd isEqual:@"size"]) {
        NSString *tab = req[@"tab"];
        if (![@[@"home",@"json",@"diff",@"clip",@"preferences"] containsObject:tab]) { reply(failure(@"无效页面"),nil); return; }
        [self resizePanel:tab];
        if (![tab isEqual:@"home"] && ![tab isEqual:@"preferences"]) {
            NSMutableArray *recents = [self.recent mutableCopy] ?: [NSMutableArray array];
            [recents removeObject:tab];
            [recents insertObject:tab atIndex:0];
            self.recent = recents;
            [self.prefs setObject:recents forKey:@"recent"];
        }
        reply([self state],nil);
    }
    else if ([cmd isEqual:@"pinWindow"]) {
        if (!self.window.inEditor) { reply(failure(@"请先打开编辑器"),nil); return; }
        self.pinned=[req[@"enabled"] boolValue];
        self.window.level=self.pinned?NSFloatingWindowLevel:NSNormalWindowLevel;
        reply([self state],nil);
    }
    else if ([cmd isEqual:@"capture"]) {
        NSInteger i=[req[@"index"] integerValue];
        self.shortcuts.capture=(i>=0 && i<4)?i:-1;
        reply(ok,nil);
    }
    else if ([cmd isEqual:@"bind"]) {
        self.shortcuts.capture=-1;
        NSString *error=[self.shortcuts bind:[req[@"index"] integerValue]
            key:[req[@"code"] integerValue] mods:[req[@"mods"] intValue]];
        if (error) {reply(failure(error),nil);return;}
        [self.prefs setObject:self.shortcuts.entries forKey:@"toolShortcuts"];
        [self updateMenu];
        reply([self state],nil);
    }
    else if ([cmd isEqual:@"hide"]) { [self hidePanel:nil]; reply(ok,nil); }
    else if ([cmd isEqual:@"restart"]) { reply([self requestRestart],nil); }
    else if ([cmd isEqual:@"quit"]) { reply(ok,nil); [NSApp terminate:nil]; }
    else if ([cmd isEqual:@"pasteStatus"]) reply([self pasteStatus],nil);
    else if ([cmd isEqual:@"revealApp"]) {
        if (!self.testDir.length)
            [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[NSBundle.mainBundle.bundleURL]];
        reply(ok,nil);
    }
    else if ([cmd isEqual:@"grant"]) {
        // Repeated permission prompts may be suppressed. Always provide a way back to Settings.
        NSURL *settings = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"];
        if (!self.testDir.length && ![NSWorkspace.sharedWorkspace openURL:settings]) {
            reply(failure(@"请手动打开「系统设置 → 隐私与安全性 → 辅助功能」。"),nil);
            return;
        }
        reply(ok,nil);
    } else if ([cmd isEqual:@"record"]) {
        BOOL enabled = [req[@"enabled"] boolValue];
        if (enabled && !self.disk) { reply(failure(self.clipError ?: @"本机数据库不可用"),nil);return; }
        if (enabled && denied(self.board)) {
            reply(failure(@"系统已拒绝读取剪贴板，请在系统设置中允许 Trio 粘贴"),nil); return;
        }
        self.changeCount = self.board.changeCount;
        self.recording = enabled;
        self.clipError = nil;
        [self.prefs setBool:enabled forKey:@"record"];
        reply([self state],nil);
    } else if ([cmd isEqual:@"retention"]) {
        NSDictionary *op=@{@"cmd":@"internal.retention",@"textDays":req[@"textDays"] ?: NSNull.null,
                           @"imageDays":req[@"imageDays"] ?: NSNull.null,
                           @"fileDays":req[@"fileDays"] ?: self.policy[@"fileDays"] ?: @0};
        dispatch_async(self.historyQueue, ^{
            NSDictionary *result = core(op);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (![result[@"ok"] boolValue]) { reply(result,nil); return; }
                self.policy=result;
                self.clipError=nil;
                reply([self state],nil);
            });
        });
    } else if ([cmd isEqual:@"read"]) {
        NSString *content = [self.board stringForType:NSPasteboardTypeString];
        reply(content.length ? @{@"ok":@YES,@"content":content} : failure(@"剪贴板中没有可读取的文本"),nil);
    } else if ([cmd isEqual:@"copy"]) {
        reply(writeClip(self.board,req) ? ok : failure(@"复制失败，内容可能为空"),nil);
    } else if ([cmd isEqual:@"use"]) {
        NSDictionary *get = @{@"cmd":@"history.get",@"id":req[@"id"] ?: @0};
        NSRunningApplication *destination = self.target;
        NSUInteger ticket = self.presentation;
        BOOL paste = [req[@"paste"] boolValue];
        NSInteger before = self.board.changeCount;
        dispatch_async(self.historyQueue, ^{
            NSDictionary *result = core(get);
            NSDictionary *item = result[@"item"];
            BOOL files = [item[@"kind"] isEqual:@"files"];
            NSArray<NSURL *> *urls = files ? restoreURLs(item[@"content"]) : nil;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!result[@"item"]) { reply(result,nil); return; }
                if (self.board.changeCount != before) {
                    reply(failure(@"剪贴板已更新，请重新选择记录"),nil); return;
                }
                if (paste && (ticket != self.presentation || !self.window.visible ||
                    (!self.testDir.length && (!NSApp.active || !self.window.keyWindow)) ||
                    (destination != self.target && ![destination isEqual:self.target]))) {
                    reply(failure(@"前台应用已切换，请重新选择记录"),nil); return;
                }
                [self useItem:item urls:urls paste:paste reply:reply];
            });
        });
    } else if (self.testDir.length && [cmd hasPrefix:@"test."]) {
        [self test:req reply:reply];
    } else if ([@[@"json",@"escape",@"diff",@"convert",@"history.list",@"history.get",@"history.pin",
                 @"history.delete",@"history.clear"] containsObject:cmd]) {
        dispatch_async([cmd hasPrefix:@"history."] ? self.historyQueue : self.engineQueue,^{
            NSDictionary *result = core(req);
            dispatch_async(dispatch_get_main_queue(),^{ reply(result,nil); });
        });
    } else reply(failure(@"未知操作"),nil);
}

// A separate pasteboard, no global shortcuts, no user settings or history.
- (void)test:(NSDictionary *)req reply:(Reply)reply {
    NSString *cmd = req[@"cmd"];
    if ([cmd isEqual:@"test.snapshot"]) {
        NSString *name = [req[@"name"] lastPathComponent];
        NSString *file = [self.testDir stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"png"]];
        [self.view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image,NSError *err) {
            NSData *png = [[NSBitmapImageRep imageRepWithData:image.TIFFRepresentation]
                          representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            reply(@{@"ok":@([png writeToFile:file atomically:YES])},nil);
        }];
    } else if ([cmd isEqual:@"test.pasteAccess"]) {
        self.testPostAccess=[req[@"post"] boolValue];
        self.testAXAccess=[req[@"ax"] boolValue];
        reply([self pasteStatus],nil);
    } else if ([cmd isEqual:@"test.lastNavigation"]) {
        reply(@{@"ok":@YES,@"url":self.testNavigationURL ?: @""},nil);
    } else if ([cmd isEqual:@"test.summon"]) {
        [self orderPanelOut];
        [self invokeShortcut:[req[@"clip"] boolValue] ? 2 : 3];
        BOOL staged = self.window.visible && self.window.alphaValue == 0;
        if ([req[@"cancel"] boolValue]) [self dismissTransientPanel];
        reply(@{@"staged":@(staged)},nil);
    } else if ([cmd isEqual:@"test.visibility"]) {
        reply(@{@"visible":@(self.window.visible),@"revealed":@(self.window.visible && self.window.alphaValue == 1)},nil);
    } else if ([cmd isEqual:@"test.blur"]) {
        BOOL visible = self.window.visible;
        [self dismissTransientPanel];
        BOOL hidden = !self.window.visible;
        if (visible && hidden) [self.window makeKeyAndOrderFront:nil];
        reply(@{@"ok":@(visible), @"hidden":@(hidden)},nil);
    } else if ([cmd isEqual:@"test.reopen"]) {
        NSDictionary *op=[self databaseRequest];
        dispatch_async(self.historyQueue, ^{
            NSDictionary *result=core(op);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (![result[@"ok"] boolValue]) { reply(result,nil);return; }
                self.policy=result;
                reply([self state],nil);
            });
        });
    } else if ([cmd isEqual:@"test.capture"]) {
        BOOL listening=self.shortcuts.capture>=0;
        [self finishCapture:[req[@"code"] integerValue] mods:[req[@"mods"] intValue]];
        reply(@{@"ok":@(listening)},nil);
    } else if ([cmd isEqual:@"test.menu"]) {
        reply(@{@"ok":@YES,@"titles":[self.toolItems valueForKey:@"title"]},nil);
    } else if ([cmd isEqual:@"test.menu.toggle"]) {
        // Exercise the same AppKit menu and action inside the isolated test window.
        NSButton *anchor=[[NSButton alloc] initWithFrame:NSMakeRect(16,32,28,24)];
        [self.view addSubview:anchor];
        __block BOOL began=NO, cancelled=NO;
        id observer=[NSNotificationCenter.defaultCenter addObserverForName:NSMenuDidBeginTrackingNotification
            object:self.statusMenu queue:nil usingBlock:^(NSNotification *note){ began=YES; }];
        NSTimer *second=[NSTimer timerWithTimeInterval:0.12 repeats:NO block:^(NSTimer *timer){
            if (self.menuTracking) {
                cancelled=YES;
                [self toggleStatusMenu:anchor];
            }
        }];
        [NSRunLoop.mainRunLoop addTimer:second forMode:NSEventTrackingRunLoopMode];
        [self toggleStatusMenu:anchor];
        [second invalidate];
        [NSNotificationCenter.defaultCenter removeObserver:observer];
        [anchor removeFromSuperview];
        reply(@{@"ok":@(began && cancelled && !self.menuTracking)},nil);
    } else if ([cmd isEqual:@"test.done"]) {
        fprintf(stderr,"Trio smoke: %s\n",[req[@"message"] UTF8String]);
        reply(@{@"ok":@YES},nil);
        [self.board releaseGlobally];
        exit([req[@"ok"] boolValue] ? 0 : 1);
    } else if ([cmd isEqual:@"test.files"]) {
        // Only fixed fixtures inside the disposable test directory. No system clipboard.
        NSURL *dir = [[NSURL fileURLWithPath:self.testDir isDirectory:YES]
            URLByAppendingPathComponent:@"行程材料" isDirectory:YES];
        NSArray<NSURL *> *urls = @[
            [dir URLByAppendingPathComponent:@"行程 01.txt" isDirectory:NO],
            [dir URLByAppendingPathComponent:@"报价 #2 (100%).json" isDirectory:NO],
            [dir URLByAppendingPathComponent:@"附件" isDirectory:YES]
        ];
        if ([req[@"verify"] boolValue]) {
            NSArray *paths = boardPaths(self.board);
            BOOL valid = [paths isEqualToArray:[urls valueForKey:@"path"]] &&
                         [self.board.types containsObject:NSPasteboardTypeFileURL];
            for (NSURL *url in urls) valid &= [url checkResourceIsReachableAndReturnError:nil];
            reply(@{@"ok":@(valid)},nil);
            return;
        }
        BOOL prepared = [NSFileManager.defaultManager createDirectoryAtURL:urls.lastObject
            withIntermediateDirectories:YES attributes:nil error:nil];
        for (NSUInteger i=0;i<2;i++) {
            prepared &= [@"{}" writeToURL:urls[i] atomically:YES encoding:NSUTF8StringEncoding error:nil];
        }
        if (!prepared) { reply(failure(@"文件测试样本未就绪"),nil);return; }
        if ([req[@"missing"] boolValue]) urls = [urls arrayByAddingObject:
            [dir URLByAppendingPathComponent:@"已移动.txt" isDirectory:NO]];
        [self.board clearContents];
        BOOL written;
        if ([req[@"legacy"] boolValue]) {
            written = [self.board setPropertyList:[urls valueForKey:@"path"] forType:legacyFiles];
        } else if ([req[@"mixed"] boolValue]) {
            NSPasteboardItem *item = [NSPasteboardItem new];
            [item setString:urls.firstObject.absoluteString forType:NSPasteboardTypeFileURL];
            [item setString:@"Finder 文件的文字表示" forType:NSPasteboardTypeString];
            written = [self.board writeObjects:@[item]];
        } else {
            written = [self.board writeObjects:urls];
        }
        if ([req[@"private"] boolValue]) [self.board setString:@"1" forType:@"org.nspasteboard.ConcealedType"];
        [self poll];
        reply(@{@"ok":@(written)},nil);
    } else if ([cmd isEqual:@"test.clip"]) {
        if (req[@"image"]) {
            NSImage *icon = [NSImage imageWithSystemSymbolName:@"airplane.circle.fill" accessibilityDescription:nil];
            writeClip(self.board,@{@"kind":@"image",@"content":smallPNG(icon,192)});
        } else {
            writeClip(self.board,req);
            if (req[@"private"]) [self.board setString:@"1" forType:@"org.nspasteboard.ConcealedType"];
        }
        [self poll];
        reply(@{@"ok":@YES},nil);
    } else reply(failure(@"未知测试操作"),nil);
}
@end

void trio_run(const char *html, const char *testDir) {
    @autoreleasepool {
        // The short-lived helper never initializes AppKit, opens history or
        // registers hotkeys. Launch the same bundle only after our parent exits.
        NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
        if (!testDir[0] && args.count == 3 && [args[1] isEqual:@"--trio-relaunch-helper"]) {
            pid_t parent = args[2].intValue;
            if (parent <= 1) return;
            for (int i = 0; i < 600 && getppid() == parent; ++i) usleep(50000);
            if (getppid() != parent) {
                const char *bundle = NSBundle.mainBundle.bundleURL.fileSystemRepresentation;
                execl("/usr/bin/open", "open", "-n", bundle, "--args", "--paste-setup", (char *)NULL);
            }
            return;
        }
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        Trio *delegate = [Trio new];
        delegate.html = [NSString stringWithUTF8String:html];
        delegate.testDir = [NSString stringWithUTF8String:testDir];
        app.delegate = delegate;
        [app run];
        (void)delegate;
    }
}
