#import "TextInputFrameFix.h"

#import <UIKit/UIKit.h>
#import <objc/runtime.h>

// Flutter keeps the hidden iOS text input view at 0×0 on iPhone. iOS 27 sizes
// the predictive / IME candidate strip from that view, so the strip collapses
// to width 0 and the keyplane constraints break. Taps then look dead and
// Backspace never reaches the field. Give the view a real width and park it
// above the window so it does not cover the Flutter controls.
static void (*rcOriginalSetFrame)(id, SEL, CGRect);

static void rcTextInputSetFrame(id self, SEL cmd, CGRect frame) {
  if (frame.size.width < 2.0 || frame.size.height < 2.0) {
    CGFloat width = UIScreen.mainScreen.bounds.size.width;
    if (width < 2.0) {
      width = 390.0;
    }
    frame = CGRectMake(0, -1000, width, 44);
  }
  rcOriginalSetFrame(self, cmd, frame);
}

void RCInstallTextInputFrameFix(void) {
  static BOOL installed = NO;
  if (installed) {
    return;
  }
  Class viewClass = NSClassFromString(@"FlutterTextInputView");
  if (viewClass == Nil) {
    return;
  }
  SEL selector = @selector(setFrame:);
  Method method = class_getInstanceMethod(viewClass, selector);
  if (method == NULL) {
    return;
  }
  rcOriginalSetFrame = (void (*)(id, SEL, CGRect))method_getImplementation(method);
  const char *encoding = method_getTypeEncoding(method);
  if (!class_addMethod(viewClass, selector, (IMP)rcTextInputSetFrame, encoding)) {
    method_setImplementation(method, (IMP)rcTextInputSetFrame);
  }
  installed = YES;
  NSLog(@"RC text input frame fix installed");
}
