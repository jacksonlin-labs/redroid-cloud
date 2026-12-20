#import "LoginTextField.h"

#import <UIKit/UIKit.h>

// Flutter's hidden text view reports an empty caret on iPhone. iOS 27 then
// lays the IME candidate strip out at width 0 and the keyboard never becomes
// usable. Login uses a real UITextField so the keyboard has a real width.
@interface RCPaddedTextField : UITextField
@end

@implementation RCPaddedTextField

- (CGRect)textRectForBounds:(CGRect)bounds {
  return CGRectInset(bounds, 12, 0);
}

- (CGRect)editingRectForBounds:(CGRect)bounds {
  return CGRectInset(bounds, 12, 0);
}

@end

@interface RCLoginTextField : NSObject <FlutterPlatformView, UITextFieldDelegate>
@end

@implementation RCLoginTextField {
  UITextField* _field;
  FlutterMethodChannel* _channel;
}

- (instancetype)initWithFrame:(CGRect)frame
                       viewId:(int64_t)viewId
                         args:(NSDictionary*)args
                    messenger:(NSObject<FlutterBinaryMessenger>*)messenger {
  self = [super init];
  if (self) {
    RCPaddedTextField* field = [[RCPaddedTextField alloc] initWithFrame:frame];
    field.autoresizingMask =
        UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    field.borderStyle = UITextBorderStyleNone;
    field.backgroundColor = UIColor.clearColor;
    field.font = [UIFont systemFontOfSize:16];
    field.textColor = UIColor.labelColor;
    field.autocorrectionType = UITextAutocorrectionTypeNo;
    field.spellCheckingType = UITextSpellCheckingTypeNo;
    field.autocapitalizationType = UITextAutocapitalizationTypeNone;
    field.smartDashesType = UITextSmartDashesTypeNo;
    field.smartQuotesType = UITextSmartQuotesTypeNo;
    field.inlinePredictionType = UITextInlinePredictionTypeNo;
    if (@available(iOS 27.0, *)) {
      field.grammarCheckingType = UITextGrammarCheckingTypeNo;
    }
    field.delegate = self;
    [field addTarget:self
                  action:@selector(editingChanged)
        forControlEvents:UIControlEventEditingChanged];

    NSString* keyboard = args[@"keyboard"];
    field.keyboardType = [keyboard isEqualToString:@"url"] ? UIKeyboardTypeURL
                                                           : UIKeyboardTypeDefault;
    field.secureTextEntry = [args[@"obscure"] boolValue];
    id enabled = args[@"enabled"];
    field.enabled = enabled == nil ? YES : [enabled boolValue];
    NSString* text = args[@"text"];
    if ([text isKindOfClass:[NSString class]]) {
      field.text = text;
    }
    NSString* action = args[@"action"];
    field.returnKeyType =
        [action isEqualToString:@"next"] ? UIReturnKeyNext : UIReturnKeyDone;
    _field = field;

    NSString* name =
        [NSString stringWithFormat:@"cloud.redroid.mobile/login-field/%lld", viewId];
    _channel = [FlutterMethodChannel methodChannelWithName:name
                                           binaryMessenger:messenger];
    __weak RCLoginTextField* weakSelf = self;
    [_channel setMethodCallHandler:^(FlutterMethodCall* call, FlutterResult result) {
      [weakSelf handleCall:call result:result];
    }];
  }
  return self;
}

- (UIView*)view {
  return _field;
}

- (void)handleCall:(FlutterMethodCall*)call result:(FlutterResult)result {
  if ([call.method isEqualToString:@"setText"]) {
    NSString* text = [call.arguments isKindOfClass:[NSString class]] ? call.arguments : @"";
    if (![_field.text isEqualToString:text]) {
      _field.text = text;
    }
    result(nil);
  } else if ([call.method isEqualToString:@"setObscure"]) {
    NSString* text = _field.text;
    _field.secureTextEntry = [call.arguments boolValue];
    _field.text = text;
    result(nil);
  } else if ([call.method isEqualToString:@"setEnabled"]) {
    _field.enabled = [call.arguments boolValue];
    result(nil);
  } else {
    result(FlutterMethodNotImplemented);
  }
}

- (void)editingChanged {
  [_channel invokeMethod:@"text" arguments:_field.text ?: @""];
}

- (void)textFieldDidBeginEditing:(UITextField*)textField {
  fprintf(stderr, "RC login field began editing\n");
  [_channel invokeMethod:@"focus" arguments:@YES];
}

- (void)textFieldDidEndEditing:(UITextField*)textField {
  [_channel invokeMethod:@"focus" arguments:@NO];
}

@end

@interface RCLoginTextFieldFactory : NSObject <FlutterPlatformViewFactory>
@end

@implementation RCLoginTextFieldFactory {
  NSObject<FlutterBinaryMessenger>* _messenger;
}

- (instancetype)initWithMessenger:(NSObject<FlutterBinaryMessenger>*)messenger {
  self = [super init];
  if (self) {
    _messenger = messenger;
  }
  return self;
}

- (NSObject<FlutterMessageCodec>*)createArgsCodec {
  return [FlutterStandardMessageCodec sharedInstance];
}

- (NSObject<FlutterPlatformView>*)createWithFrame:(CGRect)frame
                                   viewIdentifier:(int64_t)viewId
                                        arguments:(id)args {
  NSDictionary* dictionary = [args isKindOfClass:[NSDictionary class]] ? args : @{};
  return [[RCLoginTextField alloc] initWithFrame:frame
                                           viewId:viewId
                                             args:dictionary
                                        messenger:_messenger];
}

@end

void RCRegisterLoginTextField(id<FlutterPluginRegistry> registry) {
  NSObject<FlutterPluginRegistrar>* registrar =
      [registry registrarForPlugin:@"RCLoginTextField"];
  if (registrar == nil) {
    return;
  }
  RCLoginTextFieldFactory* factory =
      [[RCLoginTextFieldFactory alloc] initWithMessenger:registrar.messenger];
  [registrar registerViewFactory:factory
                                withId:@"cloud.redroid.mobile/login-field"
      gestureRecognizersBlockingPolicy:
          FlutterPlatformViewGestureRecognizersBlockingPolicyDoNotBlockGesture];
}
