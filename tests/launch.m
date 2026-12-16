// Passive timing only. Start this before opening an app normally.
// clang -fobjc-arc -framework AppKit tests/launch.m -o /tmp/trio-launch
// /tmp/trio-launch 180  # watch for 180 s. A positive value of age_ms
// is meaningful only when the process was started after this observer.
#import <AppKit/AppKit.h>
#import <libproc.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSArray *ids = @[@"local.trio.desktop", @"org.yuanli.utools", @"com.runningwithcrayons.Alfred"];
        for (NSString *identifier in ids) {
            NSArray *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier];
            printf("%s running=%lu\n", identifier.UTF8String, (unsigned long)running.count);
        }
        if (argc==1) return 0;
        NSDate *begin = NSDate.date;
        NSMutableSet *seen = [NSMutableSet set];
        // Menu bar agents can skip workspace notifications. Query only the
        // designated bundle identifiers; no windows or clipboard are read.
        [NSTimer scheduledTimerWithTimeInterval:0.005 repeats:YES block:^(NSTimer *timer) {
            for (NSString *key in ids) {
                for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:key]) {
                    NSNumber *pid = @(app.processIdentifier);
                    if ([seen containsObject:pid] || !app.finishedLaunching) continue;
                    [seen addObject:pid];
                    // Self-relaunching apps can have a nil NSRunningApplication.launchDate.
                    struct proc_bsdinfo info = {0};
                    if (proc_pidinfo(app.processIdentifier, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) continue;
                    NSDate *date = [NSDate dateWithTimeIntervalSince1970:info.pbi_start_tvsec + info.pbi_start_tvusec / 1e6];
                    double age = date ? -date.timeIntervalSinceNow*1000 : -1;
                    printf("%s %s age_ms=%.2f\n", key.UTF8String,
                           (date && [date compare:begin] == NSOrderedDescending) ? "new" : "existing",age);
                    fflush(stdout);
                }
            }
        }];
        puts("Ready");
        fflush(stdout);
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:atoi(argv[1])]];
    }
    return 0;
}
