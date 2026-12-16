#import "../native/App.m"
char *trio_request(const char *query) {
    if (strstr(query, "history.list")) return strdup("{\"ok\":true,\"matched\":1,\"total\":1,\"items\":[{\"id\":1,\"kind\":\"text\",\"title\":\"test\",\"time\":1}]}");
    if (strstr(query,"history.get")) return strdup("{\"ok\":true,\"item\":{\"id\":1,\"kind\":\"text\",\"content\":\"test\",\"time\":1}}");
    return strdup("{\"ok\":true}");
}
void trio_free(char *result) { free(result); }
static void after(int ms, void (^step)(void)) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ms*NSEC_PER_MSEC),dispatch_get_main_queue(),step);
}
@interface FrameProbe : Trio
@property double start;
@property int step, bad, shown;
@property NSString *requested;
@end
@implementation FrameProbe
- (void)trace:(NSString *)event {
    if (!self.requested) return;
    fprintf(stderr,"%d +%5.1f ms %-14s visible=%d key=%d alpha=%.2f\n",self.step,(NSProcessInfo.processInfo.systemUptime-self.start)*1000,event.UTF8String,self.window.visible,self.window.isKeyWindow,self.window.alphaValue);
}
- (void)windowDidBecomeKey:(NSNotification *)n {
    [self trace:@"key"];
    if (!self.requested) return;
    [self.view evaluateJavaScript:@"document.body.dataset.page" completionHandler:^(id page,NSError *error) {
        [self trace:[NSString stringWithFormat:@"key DOM=%@",page]];
    }];
}
- (void)sample {
    if(!self.window.visible || self.window.alphaValue<0.99) return;
    [self trace:@"revealed"];
    self.shown++;
    [self.view evaluateJavaScript:@"[document.body.dataset.page,document.activeElement.id,innerWidth,innerHeight]" completionHandler:^(id result,NSError *error) {
        fprintf(stderr,"  visible DOM: %s\n",[[result componentsJoinedByString:@" "] UTF8String]);
        if (![[result firstObject] isEqual:self.requested]) self.bad++;
    }];
}
- (void)runStep {
    if (++self.step>6) {
        fprintf(stderr,"reopens=%d visible-too-soon=%d\n",self.shown,self.bad);
        if (self.shown!=6 || self.bad) exit(2);
        self.requested=nil;
        [self orderPanelOut];
        [self invokeShortcut:2];
        [self.view evaluateJavaScript:@"document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))" completionHandler:^(id result,NSError *error) {
            if (error || [result boolValue]) exit(3);
            after(460,^{
                fprintf(stderr,"Escape during clipboard preparation, still dismissed at 460ms: %s\n", self.window.visible?"FAIL":"PASS");
                exit(self.window.visible?4:0);
            });
        }];
        return;
    }
    self.requested=nil;
    if (self.step<=4) [self hidePanel:nil]; else [self dismissTransientPanel];
    after(120,^{
        self.requested=(self.step%2)?@"clip":@"home";
        self.start=NSProcessInfo.processInfo.systemUptime;
        [NSApp activateIgnoringOtherApps:YES];
        [self invokeShortcut:self.step%2?2:3];
        [self trace:@"shortcut"];
        int before=self.shown;
        // Sample past the native 350 ms watchdog even on a busy Mac.
        for(int i=0;i<150;i++) after(4*i,^{
            if(self.shown==before) [self sample];
        });
        after(700,^{[self runStep];});
    });
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(Reply)reply {
    NSDictionary *req=message.body;
    NSString *cmd=req[@"cmd"];
    if ([cmd hasPrefix:@"probe."]) {
        if ([cmd isEqual:@"probe.ready"]) {
            [NSApp activateIgnoringOtherApps:YES];
            after(400,^{ [self runStep]; });
        } else {
            [self trace:[cmd stringByAppendingString:req[@"previous"]?:@""]];
            if ([cmd isEqual:@"probe.enter"] && ![req[@"previous"] isEqual:self.requested] && self.window.visible && self.window.alphaValue>0) self.bad++;
        }
        reply(@{},nil);
    } else [super userContentController:controller didReceiveScriptMessage:message replyHandler:reply];
}
@end
int main(void) {
    @autoreleasepool {
        NSApplication *app=NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        FrameProbe *delegate=[FrameProbe new];
        delegate.testDir=@"build";
        delegate.html=[NSString stringWithContentsOfFile:@"build/ProbeUI.html" encoding:NSUTF8StringEncoding error:nil];
        app.delegate=delegate;
        [app run];
        (void)delegate;
    }
}
