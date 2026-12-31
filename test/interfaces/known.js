// What the test of all interfaces leaves out, and what it knows that the recording does not have, each with a reason.

/** Not used at all: `Interface.member`, `Interface`, or a pattern. */
export const AVOIDED = {
  'Window\\.(alert|confirm|prompt|print)': 'opens a dialog that waits for a person',
  'Window\\.(open|close|stop|location|navigate)': 'leaves the page',
  'Window\\.show\\w+Picker': 'opens a dialog of the computer',
  'Navigation\\.(navigate|reload|back|forward|traverseTo)': 'leaves the page',
  'History\\.(back|forward|go)': 'leaves the page',
  'Location\\.(assign|reload|replace|set \\w+)': 'leaves the page',
  'Document\\.(open|close|write|writeln|set location)': 'throws the page of the test away',
  'Navigator\\.(registerProtocolHandler|install|installWebApp|share)': 'asks the person',
  'Clipboard\\.write\\w*': 'changes the clipboard of the computer',
  'ClipboardChangeEvent\\.constructor': 'ends the page in a developer build: Chromium asserts that it got its types',
  'SpeechSynthesis\\.speak': 'can be heard',
  '(LanguageModel|Summarizer|Translator|LanguageDetector|Writer|Rewriter|Proofreader)\\.create':
    'loads a model of gigabytes',
};

/** First objects that nothing else leads to. `named`: interfaces with names of their own but no length. */
export const TAGS = {
  html: 'a area audio base body br button canvas caption col data datalist del details dialog dir div dl embed fieldset font form frame frameset h1 head hr html iframe img input ins label legend li link map marquee menu meta meter object ol optgroup option output p param picture pre progress q script select slot source span style table tbody td template textarea tfoot th thead time title tr track ul video unknown-one'.split(' '), // prettier-ignore
  svg: 'svg a animate animateMotion animateTransform circle clipPath defs desc ellipse feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence filter foreignObject g image line linearGradient marker mask metadata mpath path pattern polygon polyline radialGradient rect script set stop style switch symbol text textPath title tspan use view'.split(' '), // prettier-ignore
  css: `@import url("/c1.css"); @namespace svg url(http://www.w3.org/2000/svg); @media screen { p { color: red } }
@supports (color: red) { p { color: red } } @font-face { font-family: c1; src: url(/c1.woff) } @page { margin: 1px }
@keyframes c1 { from { opacity: 0 } to { opacity: 1 } } @layer one, two; @layer one { p { color: red } }
@container (width > 1px) { p { color: red } } @property --c1 { syntax: "*"; inherits: false }
@counter-style c1 { system: cyclic; symbols: "a" } @font-feature-values c1 { @styleset { a: 1 } }
@font-palette-values --c1 { font-family: c1 } @scope (p) { p { color: red } } @starting-style { p { opacity: 0 } }
@view-transition { navigation: none } @position-try --c1 { top: 1px } p { color: blue; & b { color: red } color: red }`,
  events: ['UIEvent', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'TouchEvent', 'StorageEvent', 'MessageEvent', 'HashChangeEvent', 'FocusEvent', 'DragEvent', 'CompositionEvent', 'BeforeUnloadEvent', 'DeviceMotionEvent', 'DeviceOrientationEvent', 'TextEvent'], // prettier-ignore
  named: ['Storage', 'DOMStringMap', 'HTMLDocument', 'CSSStyleProperties'],
};

/**
 * Interfaces of which the test gets no object, so that only their constructor is used. A new interface that is not here
 * makes the test fail: give it a first object in seeds.js, or a reason here.
 */
export const UNREACHED = {
  'XR\\w+|BluetoothUUID': 'needs glasses or a headset',
  '(Bluetooth|USB|HID|Serial|MIDI|Gamepad|FontData)\\w*': 'needs a device that a person chooses',
  '(Geolocation(Position|Coordinates)|DeviceMotionEvent|PressureRecord|SensorError)\\w*': 'needs a sensor or a place',
  '(Authenticator|PublicKey|Payment|Presentation|Push|BackgroundFetch|WakeLock|Screen(Detail|s))\\w*': 'asks a person',
  '(Credential|FederatedCredential|PasswordCredential|HTML(Camera|Microphone|Geolocation)Element)': 'asks a person',
  '(PictureInPicture|DocumentPictureInPicture)\\w*|(BrowserCapture|MediaStreamTrackVideo|ImageCapture)\\w*':
    'asks a person',
  '(CropTarget|RestrictionTarget|RemotePlayback|LaunchParams|WindowControlsOverlay\\w*)': 'asks a person',
  'MediaKey\\w*|MediaSourceHandle|SourceBuffer': 'needs protected films, or a film in a worker',
  '(WebTransport)\\w*': 'needs a server with HTTP/3',
  'RTC(Encoded\\w+|Transform\\w*|RtpScriptTransformer|DataChannel)': 'needs a call that runs',
  'Performance(SoftNavigation|PaintTiming|EventTiming|ElementTiming|ServerTiming|ResourceTiming|TimingConfidence|LongAnimationFrameTiming|ScriptTiming)': 'needs a person or a page that is drawn', // prettier-ignore
  '(LayoutShift|LargestContentfulPaint|InteractionContentfulPaint|NotRestoredReason|SnapEvent|CSPViolation|IntegrityViolation|ReportBody)\\w*': 'comes only when something happens to a page', // prettier-ignore
  '(Navigation(Transition|PrecommitController|PreloadManager)|ServiceWorkerRegistration|\\w*SyncManager)': 'needs a service worker or a page that is left', // prettier-ignore
  'GPU(CompilationMessage|ExternalTexture|PipelineError|RenderPipeline|UncapturedErrorEvent)': 'needs a program for the graphics card that is wrong or that draws', // prettier-ignore
  '(Audio(ProcessingEvent|SinkInfo)|SpeechSynthesisErrorEvent|CSS(Transition|MarginRule|ImageValue|PseudoElement|Function\\w+))': 'nothing found that makes one', // prettier-ignore
  '(Subscriber|SVGUnitTypes|IDBRecord|HTMLSelectedContentElement|CreateMonitor|ElementImage|ChapterInformation|TimelineTriggerRange|TrustedHTMLParserOptions|ClipboardChangeEvent)': 'nothing found that makes one', // prettier-ignore
  NetworkInformation: 'Brave has the interface and gives no object of it',
  '(WorkerLocation|UserActivation|FileList)': 'in a worker nothing gives one',
};

/** What the recorder does not have at all, by `Interface member`. */
export const MISSING = {
  '\\w+ by name': 'reading a list by index or name passes no function; V8 tells it since build 53 (#22)',
  '\\w+ (entries|keys|values|forEach)': 'of a list these are the functions of Array, which V8 has and not Blink',
  'chrome (loadTimes|csi)': 'made by the renderer and not by Blink; recorded since build 53 (#367)',
};
