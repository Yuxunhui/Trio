#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

// Persist virtual key codes and a compact modifier mask. Capture uses only
// events sent to our own key window during recording. No global key monitor.
static NSString *const toolLabels[] = {@"JSON 编辑器", @"文本代码对比", @"剪贴板", @"工具选框"};
static const int defaultCodes[] = {kVK_ANSI_J,kVK_ANSI_D,kVK_ANSI_V,kVK_Space};
static int keyMods(NSEvent *e) {
    NSEventModifierFlags f=e.modifierFlags;
    return ((f&NSEventModifierFlagControl)?1:0) | ((f&NSEventModifierFlagOption)?2:0) |
           ((f&NSEventModifierFlagShift)?4:0) | ((f&NSEventModifierFlagCommand)?8:0);
}
static UInt32 carbonMods(int m) {
    return ((m&1)?controlKey:0)|((m&2)?optionKey:0)|((m&4)?shiftKey:0)|((m&8)?cmdKey:0);
}

static NSString *keyName(NSInteger code) {
    static NSDictionary *special;
    static NSArray *ansi;
    static dispatch_once_t once;
    dispatch_once(&once,^{
        ansi=[@"A S D F H G Z X C V § B Q W E R Y T 1 2 3 4 6 5 = 9 7 - 8 0 ] O U [ I P Return L J ' K ; \\ , / N M . Tab Space \x60 Delete" componentsSeparatedByString:@" "];
        special=@{@123:@"←",@124:@"→",@125:@"↓",@126:@"↑",@115:@"Home",@119:@"End",@116:@"PageUp",@121:@"PageDown",
          @122:@"F1",@120:@"F2",@99:@"F3",@118:@"F4",@96:@"F5",@97:@"F6",@98:@"F7",@100:@"F8",
          @101:@"F9",@109:@"F10",@103:@"F11",@111:@"F12",@105:@"F13",@107:@"F14",@113:@"F15",
          @106:@"F16",@64:@"F17",@79:@"F18",@80:@"F19",@90:@"F20"};
    });
    return code>=0 && code<(NSInteger)ansi.count ? ansi[code] : special[@(code)];
}
static NSString *comboLabel(NSInteger code,int m) {
    if (code<0) return @"";
    return [NSString stringWithFormat:@"%@%@%@%@%@",m&1?@"⌃":@"",m&2?@"⌥":@"",
            m&4?@"⇧":@"",m&8?@"⌘":@"",keyName(code)?:@"?"];
}
static NSDictionary *combo(NSInteger key,int mods,BOOL active) {
    return @{@"code":@(key),@"mods":@(mods),@"label":comboLabel(key,mods),@"active":@(active)};
}

@interface Shortcuts:NSObject {
    EventHotKeyRef _refs[4];
}
@property NSMutableArray<NSDictionary *> *entries;
@property NSUserDefaults *prefs;
@property BOOL testing;
@property NSInteger capture;
- (NSString *)bind:(NSInteger)i key:(NSInteger)code mods:(int)m;
- (NSInteger)match:(NSEvent *)event;
@end

@implementation Shortcuts
- (instancetype)initWithPreferences:(NSUserDefaults *)prefs testing:(BOOL)test {
    if((self=[super init])) {
        self.prefs=prefs;
        self.testing=test;
        self.capture=-1;
        self.entries=[NSMutableArray array];
        for (int i=0;i<4;i++) [self.entries addObject:combo(-1,0,NO)];
        NSArray *saved=[prefs arrayForKey:@"toolShortcuts"];
        for (int i=0;i<4;i++) {
            NSInteger code=defaultCodes[i];
            int m=3;
            if (saved.count==4 && [saved[i] isKindOfClass:NSDictionary.class]) {
                code=[saved[i][@"code"] integerValue];
                m=[saved[i][@"mods"] intValue];
            } else if(i==3) {
                int legacy[]={3,2,12,5};
                NSInteger old=[prefs integerForKey:@"launcher"];
                if (old>=0 && old<4) m=legacy[old];
            }
            if ([self bind:i key:code mods:m]) self.entries[i]=combo(code,m,NO);
        }
    }
    return self;
}
- (NSString *)bind:(NSInteger)i key:(NSInteger)code mods:(int)m {
    if (i<0||i>=4) return @"无效的快捷键入口";
    if (code==-2) { code=defaultCodes[i]; m=3; }
    if (code==-1) m=0;
    EventHotKeyRef ref=NULL;
    if (code!=-1) {
        if (!keyName(code)||m<0||m>15) return @"请选择字母、数字、标点、方向键、功能键或空格";
        BOOL functionKey=code>=64 && [keyName(code) hasPrefix:@"F"];
        if (!(m&11) && !functionKey) return @"请同时按下 Control、Option 或 Command 中的至少一个";
        if (m==8 && [@[@"Q",@"W",@"V",@"C",@"A",@"S",@"X",@"Z",@"H",@",",@"Tab"] containsObject:keyName(code)])
            return @"这个组合用于常见系统操作，请添加一个修饰键或改用其他组合";
        for (int n=0;n<4;n++) {
            NSDictionary *item=self.entries[n];
            if ([item[@"active"] boolValue] && [item[@"code"] integerValue]==code && [item[@"mods"] intValue]==m) {
                if (i==n) return nil;
                return [NSString stringWithFormat:@"与「%@」冲突，原快捷键已保留",toolLabels[n]];
            }
        }
        // Acquire first. A conflict must not unregister the working binding.
        EventHotKeyID identifier={'Trio',(UInt32)i};
        if (!self.testing && RegisterEventHotKey((UInt32)code,carbonMods(m),identifier,
                     GetApplicationEventTarget(),kEventHotKeyExclusive,&ref)!=noErr)
            return @"该快捷键已被系统或其他应用占用，原快捷键已保留";
    }
    if (_refs[i] && UnregisterEventHotKey(_refs[i])!=noErr) {
        if (ref) UnregisterEventHotKey(ref);
        return @"原快捷键未释放，已取消修改";
    }
    _refs[i]=ref;
    self.entries[i]=combo(code,m,code!=-1);
    return nil;
}
- (NSInteger)match:(NSEvent *)event {
    for (NSInteger i=0;i<4;i++) {
        NSDictionary *key=self.entries[i];
        if ([key[@"active"] boolValue] && [key[@"code"] intValue]==event.keyCode &&
            [key[@"mods"] intValue]==keyMods(event)) return i;
    }
    return -1;
}
- (void)dealloc {
    for (int i=0;i<4;i++) if (_refs[i]) UnregisterEventHotKey(_refs[i]);
}
@end
