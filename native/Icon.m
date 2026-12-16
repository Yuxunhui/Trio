#import <AppKit/AppKit.h>

// All points are in a 1024 px design grid measured from the top left.
static NSPoint pt(CGFloat x, CGFloat y) {
    return NSMakePoint(x, 1024 - y);
}

static NSColor *rgb(unsigned hex, CGFloat alpha) {
    return [NSColor colorWithSRGBRed:((hex >> 16) & 255) / 255.0
                               green:((hex >> 8) & 255) / 255.0
                                blue:(hex & 255) / 255.0 alpha:alpha];
}

static NSBezierPath *tile(void) {
    NSBezierPath *path = [NSBezierPath bezierPath];
    [path moveToPoint:pt(512, 100)];
    for (int i = 0; i < 4; i++) {
        [path lineToPoint:pt(638, 100)];
        [path curveToPoint:pt(821, 125) controlPoint1:pt(725, 100) controlPoint2:pt(777, 103)];
        [path curveToPoint:pt(899, 203) controlPoint1:pt(855, 142) controlPoint2:pt(882, 169)];
        [path curveToPoint:pt(924, 386) controlPoint1:pt(921, 247) controlPoint2:pt(924, 299)];
        [path lineToPoint:pt(924, 512)];
        NSAffineTransform *rotate = [NSAffineTransform transform];
        [rotate translateXBy:512 yBy:512];
        [rotate rotateByDegrees:90];
        [rotate translateXBy:-512 yBy:-512];
        [path transformUsingAffineTransform:rotate];
    }
    [path closePath];
    return path;
}

static void drawShadow(NSBezierPath *path, CGFloat offset, CGFloat radius, NSColor *color) {
    [NSGraphicsContext saveGraphicsState];
    NSShadow *shadow = [NSShadow new];
    shadow.shadowOffset = NSMakeSize(0, -offset);
    shadow.shadowBlurRadius = radius;
    shadow.shadowColor = color;
    [shadow set];
    [color setFill];
    [path fill];
    [NSGraphicsContext restoreGraphicsState];
}

static void shade(NSBezierPath *path, NSArray<NSColor *> *colors, CGFloat angle) {
    [[[NSGradient alloc] initWithColors:colors] drawInBezierPath:path angle:angle];
}

static NSBezierPath *sheet(void) {
    NSBezierPath *p = [NSBezierPath bezierPath];
    [p moveToPoint:pt(476, 234)];
    [p curveToPoint:pt(548, 234) controlPoint1:pt(499, 223) controlPoint2:pt(525, 223)];
    [p lineToPoint:pt(784, 349)];
    [p curveToPoint:pt(784, 409) controlPoint1:pt(810, 362) controlPoint2:pt(810, 396)];
    [p lineToPoint:pt(548, 524)];
    [p curveToPoint:pt(476, 524) controlPoint1:pt(525, 535) controlPoint2:pt(499, 535)];
    [p lineToPoint:pt(240, 409)];
    [p curveToPoint:pt(240, 349) controlPoint1:pt(214, 396) controlPoint2:pt(214, 362)];
    [p closePath];
    return p;
}

static NSBezierPath *layer(CGFloat y) {
    NSBezierPath *p = [NSBezierPath bezierPath];
    [p moveToPoint:pt(270, y)];
    [p lineToPoint:pt(476, y+100)];
    [p curveToPoint:pt(548, y+100) controlPoint1:pt(499, y+111) controlPoint2:pt(525, y+111)];
    [p lineToPoint:pt(754, y)];
    [p curveToPoint:pt(784, y+62) controlPoint1:pt(795, y-20) controlPoint2:pt(825, y+42)];
    [p lineToPoint:pt(548, y+177)];
    [p curveToPoint:pt(476, y+177) controlPoint1:pt(525, y+188) controlPoint2:pt(499, y+188)];
    [p lineToPoint:pt(240, y+62)];
    [p curveToPoint:pt(270, y) controlPoint1:pt(199, y+42) controlPoint2:pt(229, y-20)];
    [p closePath];
    return p;
}

static void drawIcon(CGFloat scale) {
    NSBezierPath *base = tile();
    drawShadow(base, 19, 30 * scale, rgb(0x030b31, 0.27));
    drawShadow(base, 5, 7 * scale, rgb(0x031860, 0.29));
    shade(base, @[rgb(0x49ceff, 1), rgb(0x1773ff, 1), rgb(0x2438cf, 1)], -67);
    [NSGraphicsContext saveGraphicsState];
    [base addClip];
    [[[NSGradient alloc] initWithStartingColor:rgb(0x42ebff, 0.52)
                                   endingColor:rgb(0x42ebff, 0)]
        drawFromCenter:pt(212, 87) radius:0 toCenter:pt(212, 87) radius:603 options:0];
    [base setLineWidth:10];
    [rgb(0xffffff, 0.18) setStroke];
    [base stroke];
    [NSGraphicsContext restoreGraphicsState];

    NSArray<NSBezierPath *> *sheets = @[layer(612), layer(478), sheet()];
    NSArray<NSArray *> *palettes = @[
        @[rgb(0xd2f7ff, 1), rgb(0x8cd4ff, 1), rgb(0xaddfff, 1)],
        @[rgb(0xf5ffff, 1), rgb(0xbbe8ff, 1), rgb(0xe3f7ff, 1)],
        @[rgb(0xffffff, 1), rgb(0xffffff, 1), rgb(0xe3f1ff, 1)]
    ];
    for (int i = 0; i < 3; ++i) {
        NSBezierPath *path = sheets[i];
        drawShadow(path, 15, 26 * scale, rgb(0x03166d, 0.37));
        drawShadow(path, 4, 6 * scale, rgb(0x0b2c99, 0.22));
        shade(path, palettes[i], i == 2 ? -70 : -12);
        [rgb(0xffffff, 0.38) setStroke];
        [path setLineWidth:2];
        [path stroke];
    }
}

static NSData *iconPNG(int pixels) {
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:pixels pixelsHigh:pixels
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
    NSAffineTransform *transform = [NSAffineTransform transform];
    [transform scaleBy:pixels / 1024.0];
    [transform concat];
    drawIcon(pixels / 1024.0);
    [NSGraphicsContext restoreGraphicsState];
    return [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) {
            fprintf(stderr, "Usage: %s Trio.iconset\n", argv[0]);
            return 2;
        }
        NSString *directory = [NSString stringWithUTF8String:argv[1]];
        NSError *error = nil;
        if (![[NSFileManager defaultManager] createDirectoryAtPath:directory
            withIntermediateDirectories:YES attributes:nil error:&error]) {
            fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
            return 1;
        }
        for (NSNumber *n in @[@16, @32, @128, @256, @512]) {
            for (int scale = 1; scale <= 2; ++scale) {
                @autoreleasepool {
                    NSString *name = [NSString stringWithFormat:@"icon_%@x%@%@.png",
                                      n, n, scale == 1 ? @"" : @"@2x"];
                    NSString *file = [directory stringByAppendingPathComponent:name];
                    NSData *data = iconPNG(n.intValue * scale);
                    if (![data writeToFile:file options:NSDataWritingAtomic error:&error]) {
                        fprintf(stderr, "Cannot write %s: %s\n", file.UTF8String, error.localizedDescription.UTF8String);
                        return 1;
                    }
                }
            }
        }
    }
    return 0;
}
